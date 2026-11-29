// LangGraph checkpointer on the engine's SQLite file: juena-core keeps conversation state in Postgres
// (AsyncPostgresSaver); here it is juena.sqlite. Modelled on @langchain/langgraph-checkpoint-sqlite
// (which needs better-sqlite3, a native module Zotero cannot load), over the async Db interface.
//
// Serialized values are stored as text: JSON as-is, anything else (bytes) base64. In Zotero, BLOBs
// come back as plain arrays of numbers, which is slow for whole conversations.

import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver,
  type Checkpoint,
  type CheckpointListOptions,
  type CheckpointMetadata,
  type CheckpointTuple,
  type PendingWrite,
  INTERRUPT,
  type SerializerProtocol,
  TASKS,
  WRITES_IDX_MAP,
  compareWritesSortKeys,
  copyCheckpoint,
  maxChannelVersion,
  writesSortKey,
} from "@langchain/langgraph-checkpoint";
import type { Db, Row } from "@juena-zotero/sqlite";

export const CHECKPOINT_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS checkpoints (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    parent_checkpoint_id TEXT,
    type TEXT,
    checkpoint TEXT,
    metadata TEXT,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id)
  )`,
  `CREATE TABLE IF NOT EXISTS checkpoint_writes (
    thread_id TEXT NOT NULL,
    checkpoint_ns TEXT NOT NULL DEFAULT '',
    checkpoint_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    task_path TEXT NOT NULL DEFAULT '',
    idx INTEGER NOT NULL,
    channel TEXT NOT NULL,
    type TEXT,
    value TEXT,
    PRIMARY KEY (thread_id, checkpoint_ns, checkpoint_id, task_id, idx)
  )`,
];

const utf8 = new TextDecoder();

function toText(type: string, bytes: Uint8Array): string {
  if (type === "json") return utf8.decode(bytes);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function fromText(type: string, text: string): Uint8Array | string {
  if (type === "json") return text;
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

const str = (row: Row, column: string) => {
  const v = row.get(column);
  return v === null || v === undefined ? null : String(v);
};

export class SqliteSaver extends BaseCheckpointSaver {
  private readonly db: Db;
  private ready: Promise<void> | null = null;

  constructor(db: Db, serde?: SerializerProtocol) {
    super(serde);
    this.db = db;
  }

  /** Create the tables if they are missing; runs once. */
  setup(): Promise<void> {
    this.ready ??= (async () => {
      for (const sql of CHECKPOINT_SCHEMA) await this.db.run(sql);
    })();
    return this.ready;
  }

  private async load(type: string | null, text: string | null) {
    return this.serde.loadsTyped(type ?? "json", fromText(type ?? "json", text ?? ""));
  }

  private async pendingWrites(threadId: string, ns: string, checkpointId: string): Promise<[string, string, unknown][]> {
    const rows = await this.db.run(
      `SELECT task_id, task_path, idx, channel, type, value FROM checkpoint_writes
       WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
      [threadId, ns, checkpointId],
    );
    // Sorted in JS, as the reference saver does, so the order matches live execution.
    const keyed = rows.map((row) => ({
      key: writesSortKey(str(row, "task_path") ?? "", str(row, "task_id")!, Number(row.get("idx") ?? 0)),
      row,
    }));
    keyed.sort((a, b) => compareWritesSortKeys(a.key, b.key));
    return Promise.all(
      keyed.map(async ({ row }) => [str(row, "task_id")!, str(row, "channel")!, await this.load(str(row, "type"), str(row, "value"))] as [string, string, unknown]),
    );
  }

  private async tuple(row: Row, ns: string): Promise<CheckpointTuple> {
    const threadId = str(row, "thread_id")!;
    const checkpointId = str(row, "checkpoint_id")!;
    const parentId = str(row, "parent_checkpoint_id");
    const checkpoint = (await this.load(str(row, "type"), str(row, "checkpoint"))) as Checkpoint;
    // Checkpoints before format 4 kept pending sends as the parent's writes (as MemorySaver migrates).
    if (checkpoint.v < 4 && parentId) {
      const sends = (await this.pendingWrites(threadId, ns, parentId)).filter(([, channel]) => channel === TASKS).map(([, , value]) => value);
      checkpoint.channel_values ??= {};
      checkpoint.channel_values[TASKS] = sends;
      checkpoint.channel_versions ??= {};
      const versions = Object.values(checkpoint.channel_versions);
      checkpoint.channel_versions[TASKS] = versions.length ? maxChannelVersion(...versions) : this.getNextVersion(undefined);
    }
    return {
      config: { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpointId } },
      checkpoint,
      metadata: (await this.load(str(row, "type"), str(row, "metadata"))) as CheckpointMetadata,
      parentConfig: parentId ? { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: parentId } } : undefined,
      pendingWrites: await this.pendingWrites(threadId, ns, checkpointId),
    };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    await this.setup();
    const { thread_id, checkpoint_ns = "", checkpoint_id } = (config.configurable ?? {}) as Record<string, string | undefined>;
    if (!thread_id) return undefined;
    const rows = checkpoint_id
      ? await this.db.run(
          `SELECT thread_id, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata FROM checkpoints
           WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ?`,
          [thread_id, checkpoint_ns, checkpoint_id],
        )
      : await this.db.run(
          `SELECT thread_id, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata FROM checkpoints
           WHERE thread_id = ? AND checkpoint_ns = ? ORDER BY checkpoint_id DESC LIMIT 1`,
          [thread_id, checkpoint_ns],
        );
    return rows[0] ? this.tuple(rows[0], checkpoint_ns) : undefined;
  }

  async *list(config: RunnableConfig, options?: CheckpointListOptions): AsyncGenerator<CheckpointTuple> {
    await this.setup();
    const { limit, before, filter } = options ?? {};
    const configurable = (config.configurable ?? {}) as Record<string, string | undefined>;
    const where: string[] = [];
    const args: unknown[] = [];
    if (configurable.thread_id) {
      where.push("thread_id = ?");
      args.push(configurable.thread_id);
    }
    if (configurable.checkpoint_ns !== undefined && configurable.checkpoint_ns !== null) {
      where.push("checkpoint_ns = ?");
      args.push(configurable.checkpoint_ns);
    }
    const beforeId = (before?.configurable as Record<string, unknown> | undefined)?.checkpoint_id;
    if (beforeId !== undefined) {
      where.push("checkpoint_id < ?");
      args.push(beforeId);
    }
    for (const [key, value] of Object.entries(filter ?? {})) {
      if (value === undefined) continue;
      where.push("(metadata -> ?) = ?");
      args.push(`$.${key}`, JSON.stringify(value));
    }
    let sql = `SELECT thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata FROM checkpoints`;
    if (where.length) sql += ` WHERE ${where.join(" AND ")}`;
    sql += " ORDER BY checkpoint_id DESC";
    if (limit) sql += ` LIMIT ${Math.max(0, Math.floor(Number(limit)))}`;
    for (const row of await this.db.run(sql, args)) yield await this.tuple(row, str(row, "checkpoint_ns") ?? "");
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata): Promise<RunnableConfig> {
    await this.setup();
    const configurable = (config.configurable ?? {}) as Record<string, string | undefined>;
    if (!config.configurable) throw new Error("Empty configuration supplied.");
    const threadId = configurable.thread_id;
    if (!threadId) throw new Error(`Missing "thread_id" field in passed "config.configurable".`);
    const ns = configurable.checkpoint_ns ?? "";
    const [[type1, cp], [type2, meta]] = await Promise.all([
      this.serde.dumpsTyped(copyCheckpoint(checkpoint)),
      this.serde.dumpsTyped(metadata),
    ]);
    if (type1 !== type2) throw new Error("Failed to serialize the checkpoint and its metadata to the same type.");
    await this.db.run(
      `INSERT OR REPLACE INTO checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, type, checkpoint, metadata)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [threadId, ns, checkpoint.id, configurable.checkpoint_id ?? null, type1, toText(type1, cp), toText(type2, meta)],
    );
    return { configurable: { thread_id: threadId, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string, taskPath = ""): Promise<void> {
    await this.setup();
    const configurable = (config.configurable ?? {}) as Record<string, string | undefined>;
    if (!configurable.thread_id) throw new Error("Missing thread_id field in config.configurable.");
    if (!configurable.checkpoint_id) throw new Error("Missing checkpoint_id field in config.configurable.");
    const allSpecial = writes.every(([channel]) => channel in WRITES_IDX_MAP);
    const rows = await Promise.all(
      writes.map(async ([channel, value], idx) => {
        const [type, bytes] = await this.serde.dumpsTyped(value);
        return [
          configurable.thread_id, configurable.checkpoint_ns ?? "", configurable.checkpoint_id, taskId, taskPath,
          WRITES_IDX_MAP[channel] ?? idx, channel, type, toText(type, bytes),
        ];
      }),
    );
    await this.db.transaction(async () => {
      for (const row of rows) {
        await this.db.run(
          `INSERT ${allSpecial ? "OR REPLACE" : "OR IGNORE"} INTO checkpoint_writes
           (thread_id, checkpoint_ns, checkpoint_id, task_id, task_path, idx, channel, type, value)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          row,
        );
      }
    });
  }

  /**
   * After a run: keep only the chat's latest checkpoint and its pending writes. The conversation is
   * in that checkpoint's messages; the older checkpoints are LangGraph's step history, which
   * juena-for-zotero never reads. While a question is pending (an interrupt), the latest checkpoint
   * of every namespace stays too, so a subagent can resume where it asked; otherwise subagents'
   * checkpoints go as well.
   */
  async prune(threadId: string): Promise<void> {
    await this.setup();
    await this.db.transaction(async () => {
      const [latest] = await this.db.run(
        "SELECT checkpoint_id FROM checkpoints WHERE thread_id = ? AND checkpoint_ns = '' ORDER BY checkpoint_id DESC LIMIT 1",
        [threadId],
      );
      if (!latest) return;
      const pending = await this.db.run(
        "SELECT 1 FROM checkpoint_writes WHERE thread_id = ? AND checkpoint_ns = '' AND checkpoint_id = ? AND channel = ? LIMIT 1",
        [threadId, str(latest, "checkpoint_id"), INTERRUPT],
      );
      if (!pending.length) await this.db.run("DELETE FROM checkpoints WHERE thread_id = ? AND checkpoint_ns <> ''", [threadId]);
      await this.db.run(
        `DELETE FROM checkpoints WHERE thread_id = ? AND checkpoint_id <
           (SELECT MAX(c.checkpoint_id) FROM checkpoints c WHERE c.thread_id = checkpoints.thread_id AND c.checkpoint_ns = checkpoints.checkpoint_ns)`,
        [threadId],
      );
      await this.db.run(
        `DELETE FROM checkpoint_writes WHERE thread_id = ? AND NOT EXISTS
           (SELECT 1 FROM checkpoints c WHERE c.thread_id = checkpoint_writes.thread_id
              AND c.checkpoint_ns = checkpoint_writes.checkpoint_ns AND c.checkpoint_id = checkpoint_writes.checkpoint_id)`,
        [threadId],
      );
    });
  }

  async deleteThread(threadId: string): Promise<void> {
    await this.setup();
    await this.db.transaction(async () => {
      await this.db.run("DELETE FROM checkpoints WHERE thread_id = ?", [threadId]);
      await this.db.run("DELETE FROM checkpoint_writes WHERE thread_id = ?", [threadId]);
    });
  }
}
