// Read-only access to the user's Zotero library (src/juena_for_zotero/library/client.py), and the
// interface the indexer works against, so it can be tested without Zotero.

import type { SdtDocument } from "../parsing/sdt.ts";
import { type ItemData, source_id } from "./metadata.ts";

export interface Collection {
  key: string;
  name: string;
  parent_key: string | null;
  num_items: number | null;
}

/** One PDF attachment and the item it belongs to. */
export interface PdfTarget {
  /** The parent item's data; the attachment's own for a standalone PDF. */
  item: ItemData;
  attachmentKey: string;
  /** Zotero's id of the attachment (what its extraction is keyed by). */
  attachmentId: number;
  /** False when the file is not on this computer (not synced, or a linked file that moved). */
  onDisk: boolean;
}

export const targetSourceId = (target: PdfTarget) => source_id(target.attachmentKey);

export class ItemNotFoundError extends Error {
  constructor(key: string) {
    super(`No such item in the library: ${key}`);
    this.name = "ItemNotFoundError";
  }
}

export interface Library {
  /** Every collection, sorted by name (any case). */
  collections(): Promise<Collection[]>;
  /**
   * Top-level items, in a collection or the whole library, newest change first. Standalone PDFs
   * count as items; other top-level attachments and notes do not. `text` searches as Zotero's
   * "All Fields & Tags" mode does (with full text).
   */
  topItems(options?: { collectionKey?: string | null; text?: string | null; limit?: number | null }): Promise<ItemData[]>;
  item(key: string): Promise<ItemData>;
  /** A regular item's child notes and attachments; an attachment's annotations. */
  children(key: string): Promise<ItemData[]>;
  /** Every PDF attachment of these items; a standalone PDF is its own target. */
  pdfTargets(items: ItemData[]): Promise<PdfTarget[]>;
  /**
   * The PDF's number of pages from Zotero's full-text index. When that has none: with `read`, read
   * from the PDF itself (one page is opened); without, null.
   */
  pageCount(target: PdfTarget, options: { read: boolean }): Promise<number | null>;
  /** Each page's height in PDF points (from the extraction's page list), page 1 first. */
  pageHeights(target: PdfTarget): Promise<number[]>;
  /** Zotero's structured text of the PDF, made current first (extracted if needed). */
  structuredText(target: PdfTarget, options?: { priority?: boolean }): Promise<SdtDocument>;
}
