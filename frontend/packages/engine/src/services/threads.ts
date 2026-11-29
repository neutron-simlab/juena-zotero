// A chat's next message and its history lists (src/juena_for_zotero/api/threads.py and turn.py):
// the panel sets the scope and options before every message; they are kept in memory per thread and
// become the run's context. Which history list a chat belongs to (one paper's, or the library's) is
// kept in juena.sqlite, as the Python version kept it in a small JSON file.

import type { Chats } from "@juena-zotero/core";
import type { Db } from "@juena-zotero/sqlite";
import { MAX_IMAGES_PER_MESSAGE, UPLOAD_ID } from "../agent/attachments.ts";
import type { ZoteroContext } from "../agent/runContext.ts";
import { LIBRARY, MAX_SCOPE_ITEMS, type Scope, buildScope } from "../agent/scope.ts";
import { AGENT_ID } from "../agent/factory.ts";
import type { Library } from "../library/library.ts";
import { ITEM_KEY } from "../library/metadata.ts";
import { invalid } from "./errors.ts";

export const THREADS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS thread_contexts (
    thread_id TEXT PRIMARY KEY, kind TEXT NOT NULL, item_key TEXT
  )`,
];

export interface ScopeBody {
  collection_key?: string | null;
  item_keys?: string[] | null;
  page?: number | null;
}

export type ThreadContext = { kind: "paper"; item_key: string } | { kind: "library" };

export interface TurnBody extends ScopeBody {
  context?: ThreadContext | null;
  level?: "quick" | "balanced" | "deep";
  web?: boolean;
  image_ids?: string[];
}

export interface ThreadRow {
  thread_id: string;
  title: string;
  updated_at: string;
  kind: "paper" | "library";
  item_key: string | null;
}

interface Turn {
  scope: Scope;
  level: "quick" | "balanced" | "deep";
  web: boolean;
  image_ids: string[];
}

const DEFAULT_TURN: Turn = { scope: LIBRARY, level: "balanced", web: false, image_ids: [] };
const isKey = (k: unknown) => typeof k === "string" && ITEM_KEY.test(k);

/** The Python routes' validation (ScopeIn, TurnIn, ChatContext), with their messages. */
function checkScope(body: ScopeBody): void {
  if (body.collection_key != null && !isKey(body.collection_key)) throw invalid("collection_key is not a Zotero key");
  if (body.item_keys != null) {
    if (!Array.isArray(body.item_keys) || !body.item_keys.every(isKey)) throw invalid("item_keys must be Zotero keys");
    if (body.item_keys.length > MAX_SCOPE_ITEMS) throw invalid(`at most ${MAX_SCOPE_ITEMS} item_keys`);
  }
  if (body.page != null && (!Number.isInteger(body.page) || body.page < 1)) throw invalid("page must be 1 or more");
  if (body.collection_key && body.item_keys?.length) throw invalid("give collection_key or item_keys, not both");
  if (body.page != null && !body.item_keys?.length) throw invalid("page needs item_keys");
}

function checkTurn(body: TurnBody): void {
  checkScope(body);
  if (body.level !== undefined && !["quick", "balanced", "deep"].includes(body.level)) throw invalid("level must be quick, balanced or deep");
  const ids = body.image_ids ?? [];
  if (!Array.isArray(ids) || ids.length > MAX_IMAGES_PER_MESSAGE || !ids.every((id) => UPLOAD_ID.test(id))) throw invalid("image_ids must be uploads (at most 4)");
  const context = body.context;
  if (context) {
    if (context.kind !== "paper" && context.kind !== "library") throw invalid("context.kind must be paper or library");
    if (context.kind === "paper" && !isKey(context.item_key)) throw invalid("a paper chat needs item_key");
  }
}

export class Threads {
  private readonly db: Db;
  private readonly library: Library;
  private readonly chats: Chats;
  private readonly turns = new Map<string, Turn>();
  private ready: Promise<void> | null = null;

  constructor(db: Db, library: Library, chats: Chats) {
    this.db = db;
    this.library = library;
    this.chats = chats;
  }

  private setup(): Promise<void> {
    this.ready ??= (async () => {
      for (const sql of THREADS_SCHEMA) await this.db.run(sql);
    })();
    return this.ready;
  }

  private scope(body: ScopeBody): Promise<Scope> {
    return buildScope(this.library, { collectionKey: body.collection_key ?? null, itemKeys: body.item_keys ?? [], page: body.page ?? null });
  }

  /** Everything about the next message: scope, thinking level, web, images, history list. */
  async setTurn(threadId: string, body: TurnBody): Promise<void> {
    checkTurn(body);
    this.turns.set(threadId, { scope: await this.scope(body), level: body.level ?? "balanced", web: Boolean(body.web), image_ids: [...(body.image_ids ?? [])] });
    if (body.context) {
      await this.setup();
      const itemKey = body.context.kind === "paper" ? body.context.item_key : null;
      await this.db.run("INSERT OR REPLACE INTO thread_contexts (thread_id, kind, item_key) VALUES (?, ?, ?)", [threadId, body.context.kind, itemKey]);
    }
  }

  /** The scope alone, with default options. */
  async setScope(threadId: string, body: ScopeBody): Promise<void> {
    checkScope(body);
    this.turns.set(threadId, { ...DEFAULT_TURN, scope: await this.scope(body) });
  }

  /**
   * The run context of the thread's next message. `images` takes the turn's images, which are
   * attached to that one message only (a resume, or the next message, gets none).
   */
  contextFor(threadId: string, model: string | undefined, { images }: { images: boolean }): ZoteroContext {
    const turn = this.turns.get(threadId) ?? DEFAULT_TURN;
    const context: ZoteroContext = { model, level: turn.level, web: turn.web, scope: turn.scope };
    if (images && turn.image_ids.length) {
      context.image_ids = turn.image_ids;
      this.turns.set(threadId, { ...turn, image_ids: [] });
    }
    return context;
  }

  /** One paper's chats, or the library chats, newest first. Chats never placed count as library chats. */
  async list(context: ThreadContext, limit = 50): Promise<ThreadRow[]> {
    await this.setup();
    const placed = new Map<string, { kind: string; item_key: string | null }>();
    for (const row of await this.db.run("SELECT thread_id, kind, item_key FROM thread_contexts")) {
      placed.set(String(row.get("thread_id")), { kind: String(row.get("kind")), item_key: (row.get("item_key") as string | null) ?? null });
    }
    const itemKey = context.kind === "paper" ? context.item_key : null;
    const matches = (threadId: string) => {
      const entry = placed.get(threadId) ?? { kind: "library", item_key: null };
      return entry.kind === context.kind && (context.kind !== "paper" || entry.item_key === itemKey);
    };
    return (await this.chats.list({ agentId: AGENT_ID, limit: 100 }))
      .filter((chat) => matches(chat.thread_id))
      .slice(0, Math.max(1, Math.min(100, limit)))
      .map((chat) => ({ thread_id: chat.thread_id, title: chat.title, updated_at: chat.updated_at, kind: context.kind, item_key: itemKey }));
  }

  /** Forget a deleted chat. */
  async forget(threadId: string): Promise<void> {
    this.turns.delete(threadId);
    await this.setup();
    await this.db.run("DELETE FROM thread_contexts WHERE thread_id = ?", [threadId]);
  }
}
