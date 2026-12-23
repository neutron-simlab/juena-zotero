// The Zotero agent (src/juena_for_zotero/agent/factory.py): createAgent with the library tools and
// its middleware. Outermost first:
// 1. the system prompt: SYSTEM + scope + thinking level + web rules;
// 2. context editing: earlier answers' search results are blanked for the model call only; the
//    answer in progress keeps all of its evidence;
// 3. summarization (deepagents): long chats are compacted for the model when a new question starts,
//    never mid-answer; the stored history stays whole so the panel still shows every turn. The
//    default model writes the summary, or its backup;
// 4. image attachment: the message's uploaded images become image blocks;
// 5. juena-core's per-message model choice (with the level's reasoning switch), and its backup model;
// 6. retries, so one Blablador hiccup neither fails the answer nor changes the model;
// 7. the thinking level: web tools on or off, tool budget (spent: further calls are refused, so the
//    model writes its answer), Deep's rounds;
// 8. unchecked answers: an answer that used no source is marked, so the panel can say so;
// 9. citation links: a citation the model wrote without its link gets it back from the tool results;
// 10. tool errors: a tool that fails returns the error to the model instead of ending the answer.

import { DEFAULT_MODEL, type ModelSettings, type SqliteSaver, askUserTool, buildChatModel, isHiccup, modelBackup, runtimeModelMiddleware } from "@juena-zotero/core";
import type { SqliteStore } from "@juena-zotero/rag";
import { createAgent, modelRetryMiddleware, toolErrorMiddleware } from "langchain";
import type { DocumentFiles } from "../indexing/documents.ts";
import type { Library } from "../library/library.ts";
import { type Uploads, imageAttachmentMiddleware } from "./attachments.ts";
import { type SummaryModel, clearEarlierAnswersMiddleware, turnStartSummarization } from "./context.ts";
import type { HistoryFiles } from "./history.ts";
import { citationLinksMiddleware, thinkingLevelMiddleware } from "./levels.ts";
import { SYSTEM, scopedSystemPrompt } from "./prompt.ts";
import { zoteroContext } from "./runContext.ts";
import { requestAccessTool } from "./access.ts";
import { type ScopeApprovals, memoryApprovals } from "./scopeGuard.ts";
import { makeTools } from "./tools.ts";
import { uncheckedAnswerMiddleware } from "./unchecked.ts";
import { makeWebTools } from "./web.ts";

export const AGENT_ID = "zotero";
// A search returns ~3k tokens of passages, so a Deep answer (30 calls) holds ~100k tokens of
// evidence. Past 100k tokens, earlier answers' results go first; at 150k tokens (or 150 messages)
// the chat is compacted when the next question starts, keeping the last ~40k tokens verbatim.
export const SUMMARY_TRIGGER = [{ type: "tokens", value: 150_000 }, { type: "messages", value: 150 }] as const;
export const SUMMARY_KEEP = { type: "tokens", value: 40_000 } as const;
export const CLEAR_EARLIER_RESULTS_AT = 100_000;

/** What the model sees when a tool fails: enough to try differently, without a stack trace. */
export function toolErrorText(error: unknown, name: string): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  const detail = message.trim() ? message.trim().split("\n")[0]!.slice(0, 200) : ((error as Error)?.name ?? "Error");
  return `The tool ${name} failed (${detail}). Try other arguments, another tool, or continue without it.`;
}

export interface AgentDeps {
  library: Library;
  store: SqliteStore;
  files: DocumentFiles;
  uploads: Uploads;
  saver: SqliteSaver;
  /** Where long chats' summarized messages are kept (one folder per chat). */
  history?: HistoryFiles;
  /** The Blablador key and endpoint (read when a model is built). */
  settings: () => ModelSettings;
  /** The Tavily key, or null when web search is off in settings. */
  tavilyKey: () => string | null;
  fetch?: typeof fetch;
  /** Tests: smaller summarization thresholds. */
  summaryTrigger?: { type: "tokens" | "messages"; value: number }[];
  /** Papers the user allowed beyond a chat's scope (request_access); in memory when not given. */
  approvals?: ScopeApprovals;
}

/** The compiled agent (typed loosely: its generic type does not survive this many middleware). */
export type ZoteroAgent = any;

/** The middleware, outermost first (see the top of this file). */
export function zoteroMiddleware(deps: AgentDeps) {
  const webAvailable = () => Boolean(deps.tavilyKey()?.trim());
  const withBackup = modelBackup();
  const summaryModel: SummaryModel = {
    invoke: (messages) => withBackup(DEFAULT_MODEL, (id) => buildChatModel(deps.settings(), id, "balanced", 0.1).invoke(messages)),
  };
  return [
    scopedSystemPrompt(SYSTEM, webAvailable),
    clearEarlierAnswersMiddleware({ trigger: CLEAR_EARLIER_RESULTS_AT }),
    turnStartSummarization({ summaryModel, trigger: [...(deps.summaryTrigger ?? SUMMARY_TRIGGER)], keep: SUMMARY_KEEP, history: deps.history }),
    imageAttachmentMiddleware(deps.uploads),
    runtimeModelMiddleware(deps.settings, withBackup),
    // "error": what still fails goes to the backup model, then to the user as an error, never as the answer.
    modelRetryMiddleware({ maxRetries: 2, initialDelayMs: 1000, retryOn: isHiccup, onFailure: "error" }),
    thinkingLevelMiddleware({ webAvailable }),
    uncheckedAnswerMiddleware(),
    citationLinksMiddleware(),
    toolErrorMiddleware({ onError: (error, request) => toolErrorText(error, request.toolCall.name) }),
  ];
}

/** The agent's tools: the library tools (held to the chat's scope), request_access, web search and ask_user. */
export function zoteroTools(deps: AgentDeps) {
  const approvals = deps.approvals ?? memoryApprovals();
  return [
    ...makeTools({ ...deps, approvals }),
    requestAccessTool({ library: deps.library, approvals, askedBy: AGENT_ID }),
    ...makeWebTools({ tavilyKey: deps.tavilyKey, fetch: deps.fetch }),
    askUserTool(AGENT_ID),
  ];
}

export function buildZoteroAgent(deps: AgentDeps, middleware: unknown[] = zoteroMiddleware(deps), tools: unknown[] = zoteroTools(deps)): ZoteroAgent {
  const params: Record<string, unknown> = {
    model: buildChatModel(deps.settings(), DEFAULT_MODEL, "balanced", 0.1),
    tools,
    middleware,
    contextSchema: zoteroContext,
    checkpointer: deps.saver,
    name: AGENT_ID,
  };
  return createAgent(params as never);
}
