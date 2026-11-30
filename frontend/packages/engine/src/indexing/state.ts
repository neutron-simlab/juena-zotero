// What the index knows per Zotero item, kept across restarts (src/juena_for_zotero/indexing/state.py,
// which kept it in a JSON file; here two tables in juena.sqlite). The store knows which PDFs are
// indexed (by attachment key) but not which item each belongs to, nor which PDFs were left out as
// too long: `index_parents` (attachment key → item key) and `index_skipped` (item key → why).

import type { Db } from "@juena-zotero/sqlite";

export const INDEX_STATE_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS index_parents (attachment_key TEXT PRIMARY KEY, item_key TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS index_skipped (
    item_key TEXT PRIMARY KEY, attachment_key TEXT NOT NULL, title TEXT, pages INTEGER NOT NULL
  )`,
];

export type ItemIndexState = { state: "indexed" } | { state: "skipped"; pages: number };

export class IndexState {
  private readonly db: Db;
  private ready: Promise<void> | null = null;
  constructor(db: Db) {
    this.db = db;
  }

  private setup(): Promise<void> {
    this.ready ??= (async () => {
      for (const sql of INDEX_STATE_SCHEMA) await this.db.run(sql);
    })();
    return this.ready;
  }

  async indexed(attachmentKey: string, itemKey: string): Promise<void> {
    await this.setup();
    await this.db.transaction(async () => {
      await this.db.run("INSERT OR REPLACE INTO index_parents (attachment_key, item_key) VALUES (?, ?)", [attachmentKey, itemKey]);
      await this.db.run("DELETE FROM index_skipped WHERE item_key = ?", [itemKey]);
    });
  }

  async skip(itemKey: string, attachmentKey: string, title: string | null, pages: number): Promise<void> {
    await this.setup();
    await this.db.run("INSERT OR REPLACE INTO index_skipped (item_key, attachment_key, title, pages) VALUES (?, ?, ?, ?)", [itemKey, attachmentKey, title, pages]);
  }

  /** Forget a PDF that left Zotero (its parent and any "too long" record). */
  async forget(attachmentKey: string): Promise<void> {
    await this.setup();
    await this.db.run("DELETE FROM index_parents WHERE attachment_key = ?", [attachmentKey]);
    await this.db.run("DELETE FROM index_skipped WHERE attachment_key = ?", [attachmentKey]);
  }

  /** Attachment keys whose item is known. */
  async knownAttachments(): Promise<Set<string>> {
    await this.setup();
    return new Set((await this.db.run("SELECT attachment_key FROM index_parents")).map((r) => String(r.get("attachment_key"))));
  }

  async learnParents(parents: Map<string, string>): Promise<void> {
    if (!parents.size) return;
    await this.setup();
    await this.db.transaction(async () => {
      for (const [attachment, item] of parents) {
        await this.db.run("INSERT OR REPLACE INTO index_parents (attachment_key, item_key) VALUES (?, ?)", [attachment, item]);
      }
    });
  }

  /** Item key → indexed, or skipped with its page count; items not listed are not indexed. */
  async items(indexedAttachments: Set<string>): Promise<Record<string, ItemIndexState>> {
    await this.setup();
    const out: Record<string, ItemIndexState> = {};
    for (const row of await this.db.run("SELECT item_key, pages FROM index_skipped")) {
      out[String(row.get("item_key"))] = { state: "skipped", pages: Number(row.get("pages")) };
    }
    for (const row of await this.db.run("SELECT attachment_key, item_key FROM index_parents")) {
      if (indexedAttachments.has(String(row.get("attachment_key")))) out[String(row.get("item_key"))] = { state: "indexed" };
    }
    return out;
  }
}
