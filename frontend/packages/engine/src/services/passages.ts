// Where a cited passage is (src/juena_for_zotero/api/passages.py): a citation names the passage's
// chunk; this reads that chunk's boxes (Docling's order, PDF points from the bottom-left) so the
// panel can scroll to it and highlight it, as Zotero's reader expects.

import type { SqliteStore } from "@juena-zotero/rag";
import type { Library } from "../library/library.ts";
import { label_from } from "../library/metadata.ts";
import { conflict, notFound } from "./errors.ts";

const PASSAGE_SQL = `
  SELECT c.text, c.extra, c.source_uri, s.title, s.authors
  FROM chunks c JOIN sources s ON s.source_id = c.source_id AND s.active_revision = c.source_revision
  WHERE c.source_id = ? AND c.chunk_index = ?`;

/** The passage's own text: the chunker puts its heading on the first line. */
export function quoteOf(text: string, headings: string[]): string {
  const lines = text.split("\n");
  const set = new Set(headings.map((h) => h.trim()));
  while (lines.length && headings.length && set.has(lines[0]!.trim())) lines.shift();
  return lines.join("\n").trim();
}

/** Zotero's annotation order key: page index, text offset (unknown: 0), distance from the top. */
export function sortIndex(page: number, rects: number[][], pageHeight: number | null): string {
  const top = pageHeight && rects.length ? Math.max(0, pageHeight - Math.max(...rects.map((r) => r[3]!))) : 0;
  return `${String(page - 1).padStart(5, "0")}|${"0".padStart(6, "0")}|${String(Math.floor(top)).padStart(5, "0")}`;
}

export class Passages {
  private readonly library: Library;
  private readonly store: SqliteStore;
  private readonly heights = new Map<string, Promise<number[]>>();

  constructor(library: Library, store: SqliteStore) {
    this.library = library;
    this.store = store;
  }

  private async pageHeight(attachmentKey: string, page: number): Promise<number | null> {
    if (!this.heights.has(attachmentKey)) {
      if (this.heights.size >= 256) this.heights.delete(this.heights.keys().next().value!);
      this.heights.set(attachmentKey, (async () => {
        try {
          const target = (await this.library.pdfTargets([await this.library.item(attachmentKey)])).find((t) => t.attachmentKey === attachmentKey);
          return target ? await this.library.pageHeights(target) : [];
        } catch {
          return [];
        }
      })());
    }
    return (await this.heights.get(attachmentKey)!)[page - 1] || null;
  }

  /**
   * A cited passage. With the citation's revision, a paper re-indexed since then is refused (409):
   * its passages may be numbered differently, so the chunk could be other evidence.
   */
  async passage(attachmentKey: string, chunk: number, revision: string | null = null) {
    if (revision) {
      const [source] = await this.store.db.run("SELECT active_revision FROM sources WHERE source_id = ?", [`zotero:${attachmentKey}`]);
      if (source && String(source.get("active_revision")) !== revision) {
        throw conflict("This paper was re-indexed after the answer was written; the cited passage may have changed.");
      }
    }
    const [row] = await this.store.db.run(PASSAGE_SQL, [`zotero:${attachmentKey}`, chunk]);
    if (!row) throw notFound("No such passage in the index (re-indexed since?)");
    const extra = JSON.parse(String(row.get("extra") ?? "{}")) as { pages?: number[]; year?: number | null; heading_path?: string[]; provenance?: { page_no: number; bbox: number[] | null }[] };
    const pages = extra.pages ?? [];
    const page = pages[0] ?? null;
    // Stored boxes are [l, t, r, b] with t > b; Zotero wants [x1, y1, x2, y2].
    const rects = (extra.provenance ?? []).filter((p) => p.page_no === page && p.bbox).map((p) => [p.bbox![0]!, p.bbox![3]!, p.bbox![2]!, p.bbox![1]!]);
    const pageHeight = page ? await this.pageHeight(attachmentKey, page) : null;
    const text = String(row.get("text"));
    const headings = extra.heading_path ?? [];
    return {
      attachment_key: attachmentKey,
      item_key: String(row.get("source_uri") ?? "").split("/").at(-1) || null,
      title: (row.get("title") as string | null) ?? null,
      label: label_from(JSON.parse(String(row.get("authors") ?? "[]")) as string[], extra.year ?? null),
      page,
      rects,
      text,
      quote: quoteOf(text, headings),
      section: headings.join(" > ") || null,
      page_height: pageHeight,
      sort_index: page ? sortIndex(page, rects, pageHeight) : null,
    };
  }
}
