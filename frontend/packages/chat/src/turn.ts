// What the next message is about and how to answer it: pure helpers shared by every host.
// No React and only type imports, so `node --test` loads it directly.

import type { IndexStatus, Level, LevelInfo, ModelInfo, ThreadContext, ThreadScope, TurnBody } from "@juena-zotero/client";

/** The host's own scope: the paper it shows, a collection, or the whole library. */
export interface BaseScope {
  kind: "paper" | "collection" | "library";
  itemKey?: string | null;
  collectionKey?: string | null;
  /** The page in view, for a paper. */
  page?: number | null;
}

/** A paper added to a question with @. */
export interface ExtraPaper {
  key: string;
  label: string;
  title: string;
}

export const MAX_IMAGES = 4;
export const MAX_IMAGE_SIDE = 1600;

/**
 * The search scope for one message. Added papers join the host's paper; with papers the
 * scope is those papers (the page only when the host's paper is among them), otherwise
 * the host's collection, otherwise the whole library. `includeBase` false leaves the
 * host's paper or collection out.
 */
export function scopeFor(base: BaseScope, includeBase: boolean, extras: ExtraPaper[]): ThreadScope {
  const keys: string[] = [];
  const basePaper = includeBase && base.kind === "paper" && base.itemKey ? base.itemKey : null;
  if (basePaper) keys.push(basePaper);
  for (const paper of extras) if (!keys.includes(paper.key)) keys.push(paper.key);
  if (keys.length > 0) return basePaper && base.page ? { item_keys: keys, page: base.page } : { item_keys: keys };
  if (includeBase && base.kind === "collection" && base.collectionKey) return { collection_key: base.collectionKey };
  return { collection_key: null };
}

export function buildTurn(
  context: ThreadContext,
  scope: ThreadScope,
  level: Level,
  web: boolean,
  imageIds: string[],
): TurnBody {
  return { context, ...scope, level, web, image_ids: imageIds.slice(0, MAX_IMAGES) };
}

/** Used when the server does not describe its levels (an older server). */
export const DEFAULT_LEVELS: LevelInfo[] = [
  { id: "quick", label: "Quick", hint: "Answer directly, a couple of searches, short" },
  { id: "balanced", label: "Balanced", hint: "Reasoning on, normal search" },
  { id: "deep", label: "Deep", hint: "Plan, search several times, read around every hit, check each claim" },
];

export const isLevel = (value: unknown): value is Level => value === "quick" || value === "balanced" || value === "deep";

/** "900k", "1M", "131k". */
export function formatContext(tokens: number): string {
  if (tokens >= 1_000_000) return `${Math.round(tokens / 100_000) / 10}M`.replace(".0M", "M");
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

/** The model to use: the saved choice if the server still offers it, else the server's default. */
export function pickModel(models: ModelInfo[], saved: string | null, fallback: string): string {
  const usable = models.filter((m) => m.available);
  if (saved && usable.some((m) => m.id === saved)) return saved;
  if (usable.some((m) => m.id === fallback)) return fallback;
  return usable[0]?.id ?? fallback;
}

/** The size an image is scaled to so its longer side is at most `max` pixels. */
export function scaledSize(width: number, height: number, max: number = MAX_IMAGE_SIDE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= max || longest === 0) return { width, height };
  const factor = max / longest;
  return { width: Math.round(width * factor), height: Math.round(height * factor) };
}

/** The @mention being typed just before the caret: its query and where its "@" is. */
export function mentionAt(text: string, caret: number): { query: string; start: number } | null {
  const before = text.slice(0, caret);
  const match = /(^|\s)@([^\s@]{0,40})$/.exec(before);
  if (!match) return null;
  return { query: match[2], start: before.length - match[2].length - 1 };
}

/** Remove the @mention that starts at `start` (and runs to `caret`) from the draft. */
export function removeMention(text: string, start: number, caret: number): string {
  return text.slice(0, start) + text.slice(caret).replace(/^\s/, "");
}

/** A "/command" typed as the whole draft so far: its filter text. */
export function slashQuery(text: string): string | null {
  const match = /^\/(\S*)$/.exec(text);
  return match ? match[1].toLowerCase() : null;
}

/** Elapsed time and a rough estimate of the time left, from `started_at` and the counts. */
export function jobTiming(status: IndexStatus, now: number = Date.now()): { elapsed: string; left: string | null } | null {
  if (!status.started_at) return null;
  const start = Date.parse(status.started_at);
  if (Number.isNaN(start)) return null;
  const seconds = Math.max(0, (now - start) / 1000);
  const remaining = status.total - status.done;
  let left: string | null = null;
  if (status.state === "running" && status.done >= 2 && remaining > 0) {
    left = duration((seconds / status.done) * remaining);
  }
  return { elapsed: duration(seconds), left };
}

export function duration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

/** A selection as a Markdown blockquote, followed by a blank line for the question. */
export function quote(text: string): string {
  const lines = text.trim().replace(/\r\n?/g, "\n").split("\n");
  return `${lines.map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n`;
}

/** Add a quoted selection to the draft, after anything already typed. */
export function withQuote(draft: string, text: string): string {
  const head = draft.trimEnd();
  return head ? `${head}\n\n${quote(text)}` : quote(text);
}
