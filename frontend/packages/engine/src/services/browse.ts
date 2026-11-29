// Browsing the library (src/juena_for_zotero/api/library.py): collections, a collection's or a
// search's items with their index state, and one item with its PDFs. Opening an item never
// extracts anything: page counts come from Zotero's full-text index, or are unknown.

import type { SqliteStore } from "@juena-zotero/rag";
import { storedRevisions } from "../indexing/indexer.ts";
import { ItemNotFoundError, type Library, targetSourceId } from "../library/library.ts";
import { label } from "../library/metadata.ts";
import { notFound } from "./errors.ts";

export class Browse {
  private readonly library: Library;
  private readonly store: SqliteStore;
  private readonly maxPages: () => Promise<number>;

  constructor(library: Library, store: SqliteStore, maxPages: () => Promise<number>) {
    this.library = library;
    this.store = store;
    this.maxPages = maxPages;
  }

  collections() {
    return this.library.collections();
  }

  /**
   * A collection's top-level items (the whole library without one), with their index state. With
   * `q`, only items matching it. The PDF counts count every PDF, as the index job does.
   */
  async items({ collection = null, q = null, limit = null }: { collection?: string | null; q?: string | null; limit?: number | null } = {}) {
    if (q && q.length > 200) throw new RangeError("q is longer than 200 characters");
    const top = await this.library.topItems({ collectionKey: collection, text: q, limit: limit ? Math.max(1, Math.min(50, limit)) : null });
    const targets = await this.library.pdfTargets(top);
    const revisions = await storedRevisions(this.store);
    const pdfs = new Map<string, string[]>();
    for (const t of targets) pdfs.set(t.item.key, [...(pdfs.get(t.item.key) ?? []), targetSourceId(t)]);
    return {
      pdf_total: targets.length,
      pdf_indexed: targets.filter((t) => revisions.has(targetSourceId(t))).length,
      items: top.map((item) => ({
        key: item.key,
        title: (item.title as string | undefined) ?? null,
        label: label(item),
        item_type: item.itemType,
        attachment_key: pdfs.get(item.key)?.[0]?.replace(/^zotero:/, "") ?? null,
        indexed: (pdfs.get(item.key) ?? []).some((s) => revisions.has(s)),
      })),
    };
  }

  /** One item and its PDFs: whether each is on this computer, indexed, and within the page limit. */
  async item(itemKey: string) {
    let data;
    try {
      data = await this.library.item(itemKey);
    } catch (error) {
      if (error instanceof ItemNotFoundError) throw notFound("No such item in the library");
      throw error;
    }
    const maxPages = await this.maxPages();
    const revisions = await storedRevisions(this.store);
    const pdfs = [];
    for (const t of await this.library.pdfTargets([data])) {
      const pages = t.onDisk ? await this.library.pageCount(t, { read: false }) : null;
      pdfs.push({ attachment_key: t.attachmentKey, indexed: revisions.has(targetSourceId(t)), on_disk: t.onDisk, pages, too_long: Boolean(maxPages && pages && pages > maxPages) });
    }
    return {
      key: itemKey,
      title: (data.title as string | undefined) ?? null,
      label: label(data),
      item_type: data.itemType,
      pdfs,
      indexed: pdfs.some((p) => p.indexed),
      max_pages: maxPages,
    };
  }
}
