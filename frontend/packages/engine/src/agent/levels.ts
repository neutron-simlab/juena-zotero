// Thinking levels (src/juena_for_zotero/agent/levels.py): how hard the agent works on one answer.
// Each level sets, per model call, a strategy added to the system prompt and a budget of tool calls.
// (The model's reasoning switch for the level is set where the model is built: core's
// runtimeModelMiddleware.)
//
// - Quick and Balanced have one budget per answer. When it is spent, further calls are answered with
//   "budget used up, answer now" instead of running.
// - Deep researches in rounds. At the end of a round the agent writes a progress report (found so
//   far, still open, next round) and asks the user with `ask_user`: continue, answer now, or focus
//   somewhere. The run pauses and is resumed with the user's choice, so nothing it found is lost.
//   After the last round it answers.
//
// The tools always stay defined: removed, a model such as DeepSeek writes its tool-call markup into
// the answer text instead.

import { AIMessage, type BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";
import { citeLinks, relinkCitations } from "./citations.ts";
import { contextOf, zoteroContext } from "./runContext.ts";

export const WEB_TOOLS = new Set(["web_search", "web_read"]);
export const ASK_USER = "ask_user";
export const ANSWER_NOW = "Answer now";
export const CONTINUE = "Continue researching";
export const CHECKPOINT_QUESTION = "How should I continue?";

export const BUDGET_NOTE =
  "\n\nThis answer's search budget is used up. Do not call any more tools: write the final answer now " +
  "from the passages above, and say what you could not check.";
export const ANSWER_NOW_NOTE =
  "\n\nThe user asked you to answer now. Do not call any more tools: write the final answer from your progress " +
  "reports and the passages above, and say what you could not check.";
export const BUDGET_REFUSAL = "Not run: this answer's search budget is used up. Write the final answer now from what you have.";
export const CHECKPOINT_REFUSAL = "Not run: this research round is over. Write the progress report, then call ask_user.";
/** Past the budget plus this many refused calls, the tools are removed for good. */
export const REFUSALS_BEFORE_REMOVING_TOOLS = 3;
// Tool-call markup a model may write as text (DeepSeek's DSML; Qwen-style <tool_call>).
const LEAKED_TOOL_CALL = /<\s*｜\s*DSML\s*｜[\s\S]*|<tool_call>[\s\S]*?(<\/tool_call>|$)/g;
export const CUT_OFF = "_The answer was cut off before it was written. Ask again, or choose a higher thinking level._";
export const LENGTH_NOTE = "\n\n_This answer reached the length limit and was cut off. Ask me to continue._";

export interface Level {
  id: "quick" | "balanced" | "deep";
  label: string;
  hint: string;
  /** Per answer, or per round when rounds > 1. */
  tool_budget: number;
  strategy: string;
  rounds: number;
}

export const LEVELS: Record<string, Level> = {
  quick: {
    id: "quick", label: "Quick", hint: "Fast answer from one or two searches", tool_budget: 4, rounds: 1,
    strategy:
      "Answer quickly. Make at most two searches, then answer in a few sentences or a short list. " +
      "Do not read whole pages unless a search returned nothing useful.",
  },
  balanced: {
    id: "balanced", label: "Balanced", hint: "Searches and reads as needed", tool_budget: 12, rounds: 1,
    strategy:
      "Search as often as the question needs, read around the best passages when the details matter, " +
      "and answer completely but concisely.",
  },
  deep: {
    id: "deep", label: "Deep", hint: "Researches in rounds and checks in with you", tool_budget: 40, rounds: 4,
    strategy:
      "Work like a careful researcher:\n" +
      "1. Break the question into sub-questions and say briefly what you will look for. Over a collection or the " +
      "whole library, start with `library_survey` to see which papers matter.\n" +
      "2. Search several times with different wording and from different angles (`library_survey` to find papers, " +
      "`library_retrieve` to find passages); search each paper in scope when comparing papers.\n" +
      "3. Read the pages around the strongest passages with `paper_read` before relying on them.\n" +
      "4. Check every claim against a passage you cite; note where papers disagree and why.\n" +
      "5. If web search is available and the library falls short, search the web.\n" +
      "You work in rounds of 40 tool calls. At the end of a round you will be asked to report your progress " +
      'and ask the user how to continue. If they answer "Answer now", write the final answer; otherwise ' +
      "continue in the direction they chose, building on your progress report instead of repeating searches.\n" +
      "Answer with short sections, and end with **Evidence gaps**: what the sources do not settle.",
  },
};
export const DEFAULT_LEVEL = "balanced";

export const levelOf = (id: string | null | undefined): Level => LEVELS[id ?? DEFAULT_LEVEL] ?? LEVELS[DEFAULT_LEVEL]!;

export function levelSection(levelId: string | null | undefined): string {
  const level = levelOf(levelId);
  return `\n## How hard to work on this answer: ${level.label}\n\n${level.strategy}\n`;
}

export function checkpointNote(level: Level, round: number): string {
  return (
    `\n\nResearch round ${round} of at most ${level.rounds} is over (${level.tool_budget} tool calls). ` +
    "Do not search now. First write a short progress report for the user with these headings:\n" +
    "### Found so far: the established findings, each followed by its cite link;\n" +
    "### Still open: the sub-questions not settled yet;\n" +
    "### Next round: what you would look at next.\n" +
    `Then call \`${ASK_USER}\` with the question "${CHECKPOINT_QUESTION}" and the options ` +
    `"${CONTINUE}", "${ANSWER_NOW}", and one or two "Focus on …" options naming the most promising open ` +
    "questions. Write nothing after the call."
  );
}

/** Where the answer in progress stands. */
export interface Progress {
  /** Ids of this round's tool calls (ask_user not counted), in order. */
  calls: string[];
  /** Research checkpoints the user has answered in this answer. */
  rounds_done: number;
  /** The user's last answer was "Answer now". */
  answer_now: boolean;
}

const textOf = (content: unknown) => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

/**
 * Read the answer in progress at this level: everything since the user's last message. A research
 * checkpoint is the `ask_user` call made once a round's calls are spent (the model may word it any
 * way); only its answer starts a new round. Any other question, such as "Which temperature?", keeps
 * the calls made so far.
 */
export function progress(messages: BaseMessage[], level: Level): Progress {
  let start = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (HumanMessage.isInstance(messages[i])) {
      start = i + 1;
      break;
    }
  }
  const now: Progress = { calls: [], rounds_done: 0, answer_now: false };
  const checkpoints = new Set<string>();
  for (const message of messages.slice(start)) {
    if (ToolMessage.isInstance(message) && message.name === ASK_USER) {
      if (!checkpoints.has(message.tool_call_id)) continue;
      now.rounds_done++;
      now.calls = [];
      now.answer_now = textOf(message.content).trim().toLowerCase().startsWith(ANSWER_NOW.toLowerCase());
    } else if (AIMessage.isInstance(message)) {
      for (const call of message.tool_calls ?? []) {
        if (call.name !== ASK_USER) now.calls.push(call.id!);
        else if (stage(level, now) === "checkpoint") checkpoints.add(call.id!);
      }
    }
  }
  return now;
}

/** An AI message without tool-call markup written as text, and saying so when it was cut off. */
export function stripLeakedToolCalls<T>(message: T): T {
  if (!AIMessage.isInstance(message) || typeof message.content !== "string") return message;
  let text = message.content;
  const calls = message.tool_calls ?? [];
  if (new RegExp(LEAKED_TOOL_CALL.source).test(text)) {
    text = text.replace(LEAKED_TOOL_CALL, "").trimEnd();
    if (!text.trim() && !calls.length) text = CUT_OFF;
  }
  if ((message.response_metadata as Record<string, unknown> | undefined)?.finish_reason === "length" && !calls.length) text += LENGTH_NOTE;
  if (text === message.content) return message;
  return new AIMessage({
    content: text,
    id: message.id,
    name: message.name,
    tool_calls: calls,
    invalid_tool_calls: message.invalid_tool_calls,
    additional_kwargs: message.additional_kwargs,
    response_metadata: message.response_metadata,
    usage_metadata: message.usage_metadata,
  }) as T;
}

type Stage = "searching" | "checkpoint" | "answer";

function stage(level: Level, now: Progress): Stage {
  if (now.answer_now) return "answer";
  if (now.calls.length < level.tool_budget) return "searching";
  return now.rounds_done + 1 < level.rounds ? "checkpoint" : "answer";
}

const nameOf = (t: unknown) => (t as { name?: string })?.name;

/**
 * Applies the turn's level on every model and tool call. Sits inside the runtime-model middleware,
 * so the request's model is already the one the user picked for this message.
 */
export function thinkingLevelMiddleware({ webAvailable, levels = LEVELS }: { webAvailable: () => boolean; levels?: Record<string, Level> }) {
  const levelFor = (id: string | undefined) => levels[id ?? DEFAULT_LEVEL] ?? levels[DEFAULT_LEVEL]!;
  return createMiddleware({
    name: "ThinkingLevel",
    contextSchema: zoteroContext,
    wrapModelCall: async (request, handler) => {
      const context = contextOf(request.runtime);
      const level = levelFor(context.level);
      const webOk = webAvailable() && Boolean(context.web) && level.id !== "quick";
      let tools = request.tools.filter((t) => webOk || !WEB_TOOLS.has(nameOf(t) ?? ""));
      let systemPrompt = request.systemPrompt ?? "";
      const now = progress(request.messages, level);
      const at = stage(level, now);
      if (at === "checkpoint") {
        systemPrompt += checkpointNote(level, now.rounds_done + 1);
        const ask = tools.filter((t) => nameOf(t) === ASK_USER);
        if (ask.length) tools = ask;
      } else if (at === "answer") {
        systemPrompt += now.answer_now ? ANSWER_NOW_NOTE : BUDGET_NOTE;
        if (now.calls.length >= level.tool_budget + REFUSALS_BEFORE_REMOVING_TOOLS) tools = [];
      }
      return stripLeakedToolCalls(await handler({ ...request, tools, systemPrompt }));
    },
    wrapToolCall: async (request, handler) => {
      const call = request.toolCall;
      if (call.name === ASK_USER) return handler(request);
      const level = levelFor(contextOf(request.runtime).level);
      const now = progress((request.state as { messages: BaseMessage[] }).messages, level);
      const index = now.calls.indexOf(call.id!);
      if (index < 0) return handler(request);
      const at = stage(level, { ...now, calls: now.calls.slice(0, index) });
      if (at === "searching") return handler(request);
      return new ToolMessage({ content: at === "checkpoint" ? CHECKPOINT_REFUSAL : BUDGET_REFUSAL, tool_call_id: call.id!, name: call.name });
    },
  });
}

/** The levels as the panel's options show them. */
export const levelsForUi = () => Object.values(LEVELS).map(({ id, label, hint, tool_budget, rounds }) => ({ id, label, hint, tool_budget, rounds }));

const contentText = (content: unknown) =>
  typeof content === "string" ? content : Array.isArray(content) ? content.map((b) => (typeof b === "string" ? b : (b as { text?: string })?.text ?? "")).join("") : "";

/**
 * An answer's citations keep their links: a model sometimes writes "[(Zaki et al. 2023, p. 13)]"
 * without the link a tool gave it, which leaves nothing to click and nothing to check. The link is
 * put back when the chat's tool results hold a citation with exactly that text (see relinkCitations).
 */
export function citationLinksMiddleware() {
  return createMiddleware({
    name: "CitationLinks",
    wrapModelCall: async (request, handler) => {
      const response = await handler(request);
      if (!AIMessage.isInstance(response) || typeof response.content !== "string" || !response.content.includes("[(")) return response;
      const messages = ((request.state as { messages?: BaseMessage[] })?.messages ?? []) as BaseMessage[];
      const links = citeLinks(messages.filter((m) => ToolMessage.isInstance(m)).map((m) => contentText(m.content)));
      const content = relinkCitations(response.content as string, links);
      if (content === response.content) return response;
      return new AIMessage({
        content, id: response.id, name: response.name, tool_calls: response.tool_calls, invalid_tool_calls: response.invalid_tool_calls,
        additional_kwargs: response.additional_kwargs, response_metadata: response.response_metadata, usage_metadata: response.usage_metadata,
      });
    },
  });
}
