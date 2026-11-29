// Index one PDF (src/juena_for_zotero/indexing/indexer.py), by juena-rag's documented route for
// documents with Zotero's extraction in place of Docling: read the structured text, write
// document.md, skip if its revision is the stored one, chunk, write the folder, replace the source,
// then remove the source's other folders.

import type { SqliteStore } from "@juena-zotero/rag";
import { type Library, type PdfTarget, targetSourceId } from "../library/library.ts";
import { authors, category, chunk_fields, source_title } from "../library/metadata.ts";
import { type ReadDocument, readSdt } from "../parsing/parse.ts";
import type { BlockChunker } from "../parsing/blockChunker.ts";
import { chunkBatch } from "./batch.ts";
import type { DocumentFiles } from "./documents.ts";

/** A PDF left out on purpose because it is longer than the page limit; not a failure. */
export class PdfSkipped extends Error {
  readonly pages: number;
  constructor(pages: number, limit: number) {
    super(`${pages} pages, more than the ${limit}-page limit`);
    this.name = "PdfSkipped";
    this.pages = pages;
  }
}

/** Source id → stored revision, for every source that has chunks. */
export async function storedRevisions(store: SqliteStore): Promise<Map<string, string>> {
  const revisions = new Map<string, string>();
  for (const row of await store.list_sources()) if (row.chunk_count && row.active_revision) revisions.set(row.source_id, row.active_revision);
  return revisions;
}

export interface IndexerDeps {
  library: Library;
  store: SqliteStore;
  files: DocumentFiles;
  /** Chunks blocks with the embedding model's tokenizer (in a worker inside Zotero). */
  chunker: BlockChunker;
}

export class Indexer {
  readonly library: Library;
  readonly store: SqliteStore;
  private readonly files: DocumentFiles;
  private readonly chunker: BlockChunker;

  constructor(deps: IndexerDeps) {
    this.library = deps.library;
    this.store = deps.store;
    this.files = deps.files;
    this.chunker = deps.chunker;
  }

  /** Let go of the tokenizer (tens of MB) until the next job needs it. */
  release(): void {
    this.chunker.release();
  }

  /**
   * Store one PDF's chunks. Returns their count, or null when its revision is already stored.
   * Throws PdfSkipped, before extracting a PDF not indexed yet, when it has more than `maxPages`
   * pages (0: no limit); an indexed PDF stays as it is either way.
   */
  async index(target: PdfTarget, revisions: Map<string, string>, { maxPages = 0, priority = false, signal }: { maxPages?: number; priority?: boolean; signal?: AbortSignal } = {}): Promise<number | null> {
    if (!target.onDisk) throw new Error("the PDF is not on this computer (not synced, or a linked file)");
    const sourceId = targetSourceId(target);
    const read = () => this.library.structuredText(target, { priority }).then(readSdt);
    // Indexed already: is it unchanged? (Its extraction is usually cached, so this is quick.)
    let doc: ReadDocument | null = null;
    const stored = revisions.get(sourceId);
    if (stored !== undefined) {
      doc = await read();
      if (doc.revision === stored) return null;
    }
    if (maxPages) {
      const pages = await this.library.pageCount(target, { read: true });
      if (pages !== null && pages > maxPages) throw new PdfSkipped(pages, maxPages);
    }
    doc ??= await read();
    signal?.throwIfAborted();
    const chunks = doc.locate(await this.chunker.chunk(doc.blocks, signal));
    if (!chunks.length) throw new Error("Zotero found no text in this PDF (a scan without OCR?)");

    const item = target.item;
    const uri = await this.files.write(sourceId, doc.revision, doc.markdown);
    const batch = chunkBatch(
      { ...doc, chunks },
      { source_id: sourceId, category: category(item.itemType), title: source_title(item) ?? target.attachmentKey, authors: authors(item) },
      uri,
      chunk_fields(item),
    );
    await this.store.replace_source(batch, signal);
    revisions.set(sourceId, doc.revision);
    // Only once the new revision is live (a crash before leaves the database on the old folder).
    await this.files.keepOnly(sourceId, doc.revision);
    return chunks.length;
  }
}
