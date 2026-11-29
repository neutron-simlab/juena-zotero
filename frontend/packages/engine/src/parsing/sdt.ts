// Zotero 10's Structured Document Text (Zotero.SDT): the parts the engine reads. The format is
// Zotero's own and versioned (schema 1.2.0, PDF processor 14 when this was written); readers refuse
// a schema major they do not know.

export const KNOWN_SDT_SCHEMA_MAJOR = 1;

/** A run of text, or a block (heading, paragraph, list, listitem, caption, table, math, image). */
export interface SdtNode {
  type?: string;
  text?: string;
  /** "excluded": running headers and footers; "auxiliary": floats (figures, tables, captions, equations). */
  flowClass?: string;
  anchor?: {
    /** [pageIndex, x1, y1, x2, y2] in PDF points, origin bottom-left. */
    pageRects?: number[][];
  };
  content?: SdtNode[];
}

export interface SdtPage {
  /** [x1, y1, x2, y2] of the page. */
  viewRect: number[];
  label?: string;
}

/** What Zotero.SDT.getReader() gives for one attachment, materialized. */
export interface SdtDocument {
  metadata: { processor: { type: string; version: number }; [key: string]: unknown };
  catalog: { pages: SdtPage[]; outline?: unknown[] };
  blocks: SdtNode[];
}

/** The text of a node: its own text, or its children's (joined by newlines in a list). */
export function textOf(node: SdtNode | null | undefined): string {
  if (!node || typeof node !== "object") return "";
  if (typeof node.text === "string") return node.text;
  const parts = (node.content ?? []).map(textOf);
  return parts.join(node.type === "list" ? "\n" : "");
}

/** The 1-based pages a block is on. */
export function pagesOf(block: SdtNode): number[] {
  return [...new Set((block.anchor?.pageRects ?? []).map((r) => Math.trunc(r[0]!) + 1))];
}
