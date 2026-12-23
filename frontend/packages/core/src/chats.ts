// juena-core's chats (server/chat/repository.py and the chat routes): which agent a conversation
// belongs to and what it is called, never what was said. The messages live in the checkpointer
// only, so the list and the agent cannot drift apart. juena-zotero has one user, so there is no
// owner column; the agent check stays, because resuming a thread under another graph would hand it
// a checkpoint that does not fit its state.

import type { Db, Row } from "@juena-zotero/sqlite";
import type { SqliteSaver } from "./checkpoint/sqlite.ts";
import { type ChatMessage, transcript } from "./transcript.ts";

export const CHATS_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS chats (
    thread_id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT 'New Chat',
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS ix_chats_updated ON chats (updated_at)",
];

export const NEW_CHAT_TITLE = "New Chat";
/** juena-core's limits on what a client sends (CreateChatInput, UpdateChatInput). */
export const MAX_TITLE_LENGTH = 500;
export const MAX_SUMMARY_LENGTH = 10_000;
/** What a new conversation may be named: covers the UUIDs the UI makes, and nothing with a prefix. */
const NEW_THREAD_ID = /^[A-Za-z0-9_-]{1,255}$/;

export interface ChatSummary {
  thread_id: string;
  agent_id: string;
  title: string;
  summary: string;
  created_at: string;
  updated_at: string;
}

export interface ChatDetail extends ChatSummary {
  messages: ChatMessage[];
}

/** A missing chat, or one that belongs to another agent (juena-core answers both with 404). */
export class ChatNotFoundError extends Error {
  constructor(threadId: string) {
    super(threadId);
    this.name = "ChatNotFoundError";
  }
}

const now = () => new Date().toISOString();
const COLUMNS = "thread_id, agent_id, title, summary, created_at, updated_at";

function summaryOf(row: Row): ChatSummary {
  const text = (column: string) => String(row.get(column) ?? "");
  return {
    thread_id: text("thread_id"),
    agent_id: text("agent_id"),
    title: text("title"),
    summary: text("summary"),
    created_at: text("created_at"),
    updated_at: text("updated_at"),
  };
}

function checkLength(name: string, value: string, max: number): void {
  if (value.length > max) throw new RangeError(`${name} is longer than ${max} characters`);
}

export class Chats {
  private readonly db: Db;
  private readonly saver: SqliteSaver;
  private readonly forgetFiles: (threadId: string) => Promise<void>;
  private ready: Promise<void> | null = null;

  /** `forgetFiles` removes what a chat keeps outside the database (its conversation folder). */
  constructor(db: Db, saver: SqliteSaver, forgetFiles: (threadId: string) => Promise<void> = async () => {}) {
    this.db = db;
    this.saver = saver;
    this.forgetFiles = forgetFiles;
  }

  setup(): Promise<void> {
    this.ready ??= (async () => {
      for (const sql of CHATS_SCHEMA) await this.db.run(sql);
    })();
    return this.ready;
  }

  private async row(threadId: string): Promise<ChatSummary | null> {
    const [row] = await this.db.run(`SELECT ${COLUMNS} FROM chats WHERE thread_id = ?`, [threadId]);
    return row ? summaryOf(row) : null;
  }

  /** The chat, created if it does not exist yet (juena-core's ensure_owned_chat). */
  async ensure(threadId: string, agentId: string): Promise<ChatSummary> {
    await this.setup();
    const chat = await this.row(threadId);
    if (chat) {
      if (chat.agent_id !== agentId) throw new ChatNotFoundError(threadId);
      return chat;
    }
    // Checked only when creating: a conversation that exists keeps working whatever it is named.
    if (!NEW_THREAD_ID.test(threadId)) throw new ChatNotFoundError(threadId);
    const at = now();
    await this.db.run(`INSERT INTO chats (${COLUMNS}) VALUES (?, ?, ?, '', ?, ?)`, [threadId, agentId, NEW_CHAT_TITLE, at, at]);
    return (await this.row(threadId))!;
  }

  /** Before each message: the chat, created if new, moved to the top of the list. */
  async beginTurn(threadId: string, agentId: string): Promise<ChatSummary> {
    await this.ensure(threadId, agentId);
    await this.db.run("UPDATE chats SET updated_at = ? WHERE thread_id = ?", [now(), threadId]);
    return (await this.row(threadId))!;
  }

  async create(threadId: string, agentId: string, title = NEW_CHAT_TITLE): Promise<ChatSummary> {
    checkLength("title", title, MAX_TITLE_LENGTH);
    await this.ensure(threadId, agentId);
    return this.update(threadId, { title });
  }

  /** One chat, with its messages from the checkpointer unless `messages` is false. */
  async get(threadId: string, { messages = true } = {}): Promise<ChatDetail | ChatSummary> {
    await this.setup();
    const chat = await this.row(threadId);
    if (!chat) throw new ChatNotFoundError(threadId);
    if (!messages) return chat;
    const tuple = await this.saver.getTuple({ configurable: { thread_id: threadId } });
    const values = (tuple?.checkpoint.channel_values ?? {}) as { messages?: unknown[] };
    return { ...chat, messages: transcript(values.messages ?? []) };
  }

  /** Newest first, for one agent or all. */
  async list({ agentId, limit = 50 }: { agentId?: string; limit?: number } = {}): Promise<ChatSummary[]> {
    await this.setup();
    const n = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = agentId === undefined
      ? await this.db.run(`SELECT ${COLUMNS} FROM chats ORDER BY updated_at DESC LIMIT ${n}`)
      : await this.db.run(`SELECT ${COLUMNS} FROM chats WHERE agent_id = ? ORDER BY updated_at DESC LIMIT ${n}`, [agentId]);
    return rows.map(summaryOf);
  }

  /** Replace a title only while it is still `from`; the chat keeps its place in the list. */
  async retitle(threadId: string, from: string, to: string): Promise<boolean> {
    await this.setup();
    await this.db.run("UPDATE chats SET title = ? WHERE thread_id = ? AND title = ?", [to, threadId, from]);
    return (await this.row(threadId))?.title === to;
  }

  /** Rename or re-summarize; a blank title becomes "New Chat". */
  async update(threadId: string, { title, summary }: { title?: string; summary?: string }): Promise<ChatSummary> {
    await this.setup();
    if (!(await this.row(threadId))) throw new ChatNotFoundError(threadId);
    if (title !== undefined) {
      checkLength("title", title, MAX_TITLE_LENGTH);
      await this.db.run("UPDATE chats SET title = ?, updated_at = ? WHERE thread_id = ?", [title.trim() || NEW_CHAT_TITLE, now(), threadId]);
    }
    if (summary !== undefined) {
      checkLength("summary", summary, MAX_SUMMARY_LENGTH);
      await this.db.run("UPDATE chats SET summary = ?, updated_at = ? WHERE thread_id = ?", [summary, now(), threadId]);
    }
    return (await this.row(threadId))!;
  }

  /**
   * Everything the chat left: its checkpoints and files, then the row (a crash in between leaves an
   * empty chat that can be deleted again, never messages without a chat). The caller refuses this
   * while the chat has a run.
   */
  async delete(threadId: string): Promise<void> {
    await this.setup();
    if (!(await this.row(threadId))) throw new ChatNotFoundError(threadId);
    await this.saver.deleteThread(threadId);
    await this.forgetFiles(threadId);
    await this.db.run("DELETE FROM chats WHERE thread_id = ?", [threadId]);
  }
}
