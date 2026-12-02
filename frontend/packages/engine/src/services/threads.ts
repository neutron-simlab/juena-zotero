// A chat's next message and its history lists (src/juena_for_zotero/api/threads.py and turn.py):
// the panel sets the scope and options before every message; they are kept in memory per thread and
// become the run's context. Which history list a chat belongs to (one paper's, or the library's) is
// kept in juena.sqlite, as the Python version kept it in a small JSON file.

import type { Chats } from "@juena-zotero/core";
import type { Db } from "@juena-zotero/sqlite";
import { MAX_IMAGES_PER_MESSAGE, UPLOAD_ID } from "../agent/attachments.ts";
import { type ZoteroContext, zoteroContext } from "../agent/runContext.ts";
import { LIBRARY, MAX_SCOPE_ITEMS, type Scope, buildScope } from "../agent/scope.ts";
import type { ScopeApprovals } from "../agent/scopeGuard.ts";
import { AGENT_ID } from "../agent/factory.ts";
import type { Library } from "../library/library.ts";
import { ITEM_KEY } from "../library/metadata.ts";
import { invalid } from "./errors.ts";

export const THREADS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS thread_contexts (
    thread_id TEXT PRIMARY KEY, kind TEXT NOT NULL, item_key TEXT
  )`,
  // Papers the user allowed in a chat beyond its scope (request_access).
  `CREATE TABLE IF NOT EXISTS thread_approvals (
    thread_id TEXT NOT NULL, item_key TEXT NOT NULL, PRIMARY KEY (thread_id, item_key)
  )`,
  // Which chat sent which uploaded image, so deleting a chat removes the images only it used.
  `CREATE TABLE IF NOT EXISTS thread_uploads (
    thread_id TEXT NOT NULL, upload_id TEXT NOT NULL, PRIMARY KEY (thread_id, upload_id)
  )`,
  // What the chat's latest message ran with (model, level, web, scope), so a question it paused on
  // resumes with the same options, after a restart too.
  `CREATE TABLE IF NOT EXISTS thread_runs (
    thread_id TEXT PRIMARY KEY, context TEXT NOT NULL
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

export class Threads implements ScopeApprovals {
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

  /** Keep what a message runs with (its images aside): a question it pauses on resumes with the same. */
  async keepRun(threadId: string, context: ZoteroContext): Promise<void> {
    const kept: ZoteroContext = { model: context.model, level: context.level, web: context.web, scope: context.scope };
    await this.setup();
    await this.db.run("INSERT OR REPLACE INTO thread_runs (thread_id, context) VALUES (?, ?)", [threadId, JSON.stringify(kept)]);
  }

  /** What the chat's latest message ran with, or null when nothing was kept (a run from before 0.1.3). */
  async keptRun(threadId: string): Promise<ZoteroContext | null> {
    await this.setup();
    const [row] = await this.db.run("SELECT context FROM thread_runs WHERE thread_id = ?", [threadId]);
    if (!row) return null;
    const parsed = zoteroContext.safeParse(JSON.parse(String(row.get("context"))));
    return parsed.success ? parsed.data : null;
  }

  /**
   * One paper's chats, or the library chats, newest first. Chats never placed count as library chats.
   * The list is chosen in SQL before the limit, so newer chats elsewhere never push one out.
   */
  async list(context: ThreadContext, limit = 50): Promise<ThreadRow[]> {
    await this.setup();
    await this.chats.setup();
    const n = Math.max(1, Math.min(100, Math.floor(limit)));
    const itemKey = context.kind === "paper" ? context.item_key : null;
    const select = "SELECT c.thread_id, c.title, c.updated_at FROM chats c LEFT JOIN thread_contexts t ON t.thread_id = c.thread_id";
    const rows =
      context.kind === "paper"
        ? await this.db.run(`${select} WHERE c.agent_id = ? AND t.kind = 'paper' AND t.item_key = ? ORDER BY c.updated_at DESC LIMIT ${n}`, [AGENT_ID, itemKey])
        : await this.db.run(`${select} WHERE c.agent_id = ? AND (t.kind IS NULL OR t.kind = 'library') ORDER BY c.updated_at DESC LIMIT ${n}`, [AGENT_ID]);
    return rows.map((row) => ({
      thread_id: String(row.get("thread_id")),
      title: String(row.get("title") ?? ""),
      updated_at: String(row.get("updated_at") ?? ""),
      kind: context.kind,
      item_key: itemKey,
    }));
  }

  /** Images sent in this chat. */
  async recordUploads(threadId: string, uploadIds: string[]): Promise<void> {
    if (!uploadIds.length) return;
    await this.setup();
    for (const id of uploadIds) await this.db.run("INSERT OR IGNORE INTO thread_uploads (thread_id, upload_id) VALUES (?, ?)", [threadId, id]);
  }

  /** Images sent in this chat, with a message that failed before it was saved too. */
  async uploadsOf(threadId: string): Promise<string[]> {
    await this.setup();
    return (await this.db.run("SELECT upload_id FROM thread_uploads WHERE thread_id = ?", [threadId])).map((r) => String(r.get("upload_id")));
  }

  /** Of these images, the ones some chat still uses. */
  async uploadsInUse(uploadIds: string[]): Promise<Set<string>> {
    await this.setup();
    const used = new Set<string>();
    for (const id of uploadIds) {
      if ((await this.db.run("SELECT 1 AS one FROM thread_uploads WHERE upload_id = ? LIMIT 1", [id])).length) used.add(id);
    }
    return used;
  }

  /** Papers the user allowed in this chat beyond its scope. */
  async approved(threadId: string): Promise<string[]> {
    await this.setup();
    return (await this.db.run("SELECT item_key FROM thread_approvals WHERE thread_id = ?", [threadId])).map((r) => String(r.get("item_key")));
  }

  async approve(threadId: string, itemKey: string): Promise<void> {
    await this.setup();
    await this.db.run("INSERT OR IGNORE INTO thread_approvals (thread_id, item_key) VALUES (?, ?)", [threadId, itemKey]);
  }

  /** Forget a deleted chat. */
  async forget(threadId: string): Promise<void> {
    this.turns.delete(threadId);
    await this.setup();
    await this.db.run("DELETE FROM thread_contexts WHERE thread_id = ?", [threadId]);
    await this.db.run("DELETE FROM thread_approvals WHERE thread_id = ?", [threadId]);
    await this.db.run("DELETE FROM thread_uploads WHERE thread_id = ?", [threadId]);
    await this.db.run("DELETE FROM thread_runs WHERE thread_id = ?", [threadId]);
  }
}
