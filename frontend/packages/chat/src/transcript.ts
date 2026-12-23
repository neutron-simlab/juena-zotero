// The transcript model shared by both apps, and the pure helpers around it.
// No React and only type imports, so `node --test` loads it directly.

import type { ChatMessage, ClarificationEvent, Level, LevelInfo } from "@juena-zotero/client";

export interface Step {
  id: string;
  label: string;
  done: boolean;
  failed?: boolean;
  /** The tool's name, when known. */
  tool?: string;
}

/** An image shown in a question's bubble. */
export interface UiImage {
  src: string;
  name?: string;
}

/** A question the assistant paused to ask (`ask_user`), e.g. how to continue a Deep research round. */
export interface AskedQuestion {
  interruptId: string;
  text: string;
  options: string[];
  /** How many of the answer's text parts came before the question (the progress report). */
  partIndex: number;
  /** The user's reply, once given. */
  answered?: string;
}

export interface UiMessage {
  id: string;
  role: "user" | "assistant";
  /** The questions this answer asked the user, in order; only the last can still be open. */
  questions?: AskedQuestion[];
  /** The thinking level the answer was asked with (known for answers sent in this session). */
  level?: Level;
  /** The answer used no source, so a note under it says so. */
  unchecked?: boolean;
  /** Images attached to a question. */
  images?: UiImage[];
  /** How an answer was made, e.g. "Deep · DeepSeek V4.1 Flash". */
  meta?: string;
  /** Finalised text blocks, one per complete `message` event (or history entry). */
  parts: string[];
  /** Streamed tokens not yet confirmed by a `message` event. */
  pending: string;
  steps: Step[];
  streaming?: boolean;
  stopped?: boolean;
  error?: string;
}

export function messageText(m: UiMessage): string {
  return [...m.parts, m.pending].filter((s) => s.trim() !== "").join("\n\n");
}

let seq = 0;
export const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${(seq++).toString(36)}`;

export function titleFrom(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > 60 ? `${line.slice(0, 57)}…` : line || "New Chat";
}

export const prettyTool = (name: string) => (name === "ask_user" ? "Asked you" : name.replace(/_/g, " "));

/** The question as stored on a message: after the text written so far. */
export function askedQuestion(event: ClarificationEvent, message: UiMessage): AskedQuestion {
  return { interruptId: event.interrupt_id, text: event.question, options: event.options, partIndex: message.parts.length };
}

/** The question this answer still waits on, if any. */
export function openQuestion(message: UiMessage): AskedQuestion | undefined {
  const last = message.questions?.at(-1);
  return last?.answered === undefined ? last : undefined;
}

/** The message with this question's reply set, or open again (undefined). */
export function answerQuestion(message: UiMessage, interruptId: string, answered: string | undefined): UiMessage {
  return { ...message, questions: message.questions?.map((q) => (q.interruptId === interruptId ? { ...q, answered } : q)) };
}

/** The assistant message whose question is still unanswered, if any (the last one). */
export function pendingQuestion(messages: UiMessage[]): UiMessage | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant") return openQuestion(m) ? m : null;
  }
  return null;
}

/**
 * Put a question the server is still waiting on (`GET /threads/{id}/pending-interrupt`) back on
 * the reloaded transcript: on the last answer, or on a new empty answer if the chat ends with a question.
 */
export function withPendingQuestion(messages: UiMessage[], event: ClarificationEvent): UiMessage[] {
  const last = messages[messages.length - 1];
  if (last && last.role === "assistant") {
    return [...messages.slice(0, -1), { ...last, questions: [...(last.questions ?? []), askedQuestion(event, last)] }];
  }
  const answer: UiMessage = { id: uid("a"), role: "assistant", parts: [], pending: "", steps: [] };
  return [...messages, { ...answer, questions: [askedQuestion(event, answer)] }];
}

/**
 * Whether to offer "Go deeper" under an answer: a finished Balanced answer that used its whole
 * tool budget, so it probably stopped short.
 */
export function canGoDeeper(message: UiMessage, levels: LevelInfo[]): boolean {
  if (message.role !== "assistant" || message.streaming || message.level !== "balanced") return false;
  if (openQuestion(message)) return false;
  const budget = levels.find((l) => l.id === "balanced")?.tool_budget ?? 12;
  // Questions to the user do not count against the budget.
  return message.steps.filter((s) => s.tool !== "ask_user").length >= budget;
}

export interface HistoryOptions {
  /** URL of an uploaded image, for the thumbnails of a question. */
  imageUrl?: (uploadId: string) => string;
  /** Display name of a model id, for the tag under an answer. */
  modelLabel?: (modelId: string) => string;
}

/** Rebuild the transcript from `GET /chats/{id}`: one assistant bubble per turn, tool traffic folded into steps. */
export function fromHistory(history: ChatMessage[], options: HistoryOptions = {}): UiMessage[] {
  const out: UiMessage[] = [];
  for (const m of history) {
    const content = typeof m.content === "string" ? m.content : "";
    if (m.type === "human") {
      const images = (m.custom_data?.attachments ?? [])
        .filter((a) => a.upload_id && (a.media_type ?? "image/").startsWith("image/"))
        .map((a) => ({ src: options.imageUrl ? options.imageUrl(a.upload_id!) : a.upload_id!, name: a.name }));
      out.push({
        id: m.id ?? uid("h"),
        role: "user",
        parts: [content],
        pending: "",
        steps: [],
        ...(images.length ? { images } : {}),
      });
    } else if (m.type === "ai") {
      const steps: Step[] = (m.tool_calls ?? []).map((c) => ({
        id: c.id ?? uid("s"),
        label: prettyTool(c.name),
        done: true,
        tool: c.name,
      }));
      const model = m.response_metadata?.model_name;
      const meta = model ? (options.modelLabel ? options.modelLabel(model) : model) : undefined;
      const asked = (partIndex: number): AskedQuestion[] =>
        (m.custom_data?.answered_questions ?? []).map((q) => ({ interruptId: uid("q"), text: q.question, options: [], partIndex, answered: q.answer }));
      const last = out[out.length - 1];
      if (last && last.role === "assistant") {
        if (content.trim()) last.parts.push(content);
        last.steps.push(...steps);
        if (meta) last.meta = meta;
        if (m.response_metadata?.unchecked) last.unchecked = true;
        last.questions = [...(last.questions ?? []), ...asked(last.parts.length)];
      } else {
        out.push({
          id: m.id ?? uid("a"),
          role: "assistant",
          parts: content.trim() ? [content] : [],
          pending: "",
          steps,
          ...(meta ? { meta } : {}),
          unchecked: m.response_metadata?.unchecked,
          questions: asked(content.trim() ? 1 : 0),
        });
      }
    }
  }
  return out;
}

/** The conversation as Markdown, for export. */
export function toMarkdown(title: string, messages: UiMessage[], when: Date = new Date()): string {
  const lines = [`# ${title.trim() || "JüNA chat"}`, "", `_Exported from JüNA-Zotero, ${when.toISOString().slice(0, 10)}_`, ""];
  for (const m of messages) {
    const text = messageText(m).trim();
    if (m.role === "user") {
      lines.push("## You", "");
      if (m.images?.length) lines.push(`_${m.images.length} image${m.images.length === 1 ? "" : "s"} attached_`, "");
      lines.push(text, "");
    } else if (text) {
      lines.push(`## JüNA${m.meta ? ` (${m.meta})` : ""}`, "", text, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** A file name for an exported chat. */
export function exportFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${slug || "juena-chat"}.md`;
}

/** "now", "5m", "3h", "2d", or a short date. */
export function relativeTime(iso: string, now: number = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "";
  const s = Math.round((now - t) / 1000);
  if (s < 60) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h`;
  const d = Math.round(h / 24);
  if (d < 7) return `${d}d`;
  return new Date(t).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

/**
 * A citation link: the PDF attachment to open, the page (1-based) if the link names one, and the
 * passage (`chunk`) when the link comes from a search, so the reader can highlight it.
 */
export interface Citation {
  attachmentKey: string;
  page: number | null;
  chunk: number | null;
  /** The index revision the chunk number belongs to (links written before revisions: null). */
  revision: string | null;
}

const ZOTERO_KEY = /^[A-Z0-9]{8}$/;

/**
 * Read a citation link written by the agent: `/api/zotero/open?item=KEY&page=N&chunk=I` (any prefix
 * or host, so links written without the proxy prefix work too) or `zotero://open-pdf/library/items/KEY?page=N`.
 */
export function parseCitation(href: string | undefined): Citation | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, "http://relative.invalid");
  } catch {
    return null;
  }
  let key: string | null;
  if (url.protocol === "zotero:") {
    if (url.host !== "open-pdf") return null;
    key = /\/items\/([^/?#]+)$/.exec(url.pathname)?.[1] ?? null;
  } else if (url.pathname.endsWith("/zotero/open")) {
    key = url.searchParams.get("item");
  } else {
    return null;
  }
  if (!key || !ZOTERO_KEY.test(key)) return null;
  const page = Number(url.searchParams.get("page"));
  const chunkParam = url.searchParams.get("chunk");
  const chunk = chunkParam === null || chunkParam === "" ? NaN : Number(chunkParam);
  const revision = url.searchParams.get("rev");
  return {
    attachmentKey: key,
    page: Number.isInteger(page) && page > 0 ? page : null,
    chunk: Number.isInteger(chunk) && chunk >= 0 ? chunk : null,
    revision: revision && /^[0-9a-f]{8,64}$/.test(revision) ? revision : null,
  };
}

/** A citation as it appears in an answer: its link text, e.g. "(Smith 2020, p. 4)". */
export interface CitedSource {
  label: string;
  href: string;
  citation: Citation;
}

const MARKDOWN_LINK = /\[([^\]]+)\]\(([^)\s]+)\)/g;

/** The citations an answer uses, in order of first use, each passage once. */
export function citationsIn(text: string): CitedSource[] {
  const seen = new Set<string>();
  const out: CitedSource[] = [];
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const citation = parseCitation(match[2]);
    if (!citation) continue;
    const id = `${citation.attachmentKey}:${citation.page ?? ""}:${citation.chunk ?? ""}:${citation.revision ?? ""}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ label: match[1].replace(/^\(|\)$/g, ""), href: match[2], citation });
  }
  return out;
}

/** The last question asked, for Up in an empty composer. */
export function lastQuestion(messages: UiMessage[]): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") return messageText(messages[i]) || null;
  }
  return null;
}
