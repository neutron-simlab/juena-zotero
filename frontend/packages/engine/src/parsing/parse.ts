// One paper from Zotero's extraction to what the store takes: document.md, its revision, and the
// chunks with their place in it (lines, pages, boxes), following juena-rag's documented route for
// documents (REVISIONS-AND-ARTIFACTS.md) with Zotero's extraction in place of Docling.

import { compute_content_hash, document_revision } from "@juena-zotero/rag";
import { CHUNKER_ID, MAX_TOKENS, type SdtChunk, chunkBlocks } from "./chunker.ts";
import { documentMarkdown } from "./document.ts";
import type { SdtDocument, SdtNode } from "./sdt.ts";
import { QWEN3_TOKENIZER, type TokenCounter } from "./tokenizer.ts";

/** How chunks are made; part of the revision, so changing any of it re-indexes. */
export const CHUNKING = {
  chunker: CHUNKER_ID,
  max_tokens: MAX_TOKENS,
  tokenizer: `${QWEN3_TOKENIZER.repo}@${QWEN3_TOKENIZER.revision}`,
} as const;

/** The fields of a juena-rag LayoutChunk that come from the document itself. */
export interface ParsedChunk {
  text: string;
  heading_path: string[];
  start_line: number;
  end_line: number;
  pages: number[];
  /** Box per block and page: Docling's [l, t, r, b] in PDF points from the bottom-left (t > b). */
  provenance: { page_no: number; bbox: [number, number, number, number]; charspan: null }[];
}

/** A paper read from its extraction: document.md and its revision, before any chunking. */
export interface ReadDocument {
  /** document.md, as UTF-8 bytes (what is hashed and written). */
  markdown: Uint8Array;
  /** juena-rag's document_revision of `markdown` and CHUNKING. */
  revision: string;
  /** sha256 of `markdown` (the source's artifact_hash). */
  artifact_hash: string;
  /** "zotero-sdt/<type>-<processor version>", e.g. "zotero-sdt/pdf-14". */
  parser: string;
  /** The blocks to chunk (chunkBlocks, possibly in a worker). */
  blocks: SdtNode[];
  /** Chunks of those blocks, with their place in document.md. */
  locate(chunks: SdtChunk[]): ParsedChunk[];
}

export type ParsedDocument = Omit<ReadDocument, "blocks" | "locate"> & { chunks: ParsedChunk[] };

export function readSdt(doc: SdtDocument): ReadDocument {
  const { markdown: text, lines } = documentMarkdown(doc.blocks);
  const markdown = new TextEncoder().encode(text);
  return {
    markdown,
    revision: document_revision(markdown, CHUNKING),
    artifact_hash: compute_content_hash(text),
    parser: `zotero-sdt/${doc.metadata.processor.type}-${doc.metadata.processor.version}`,
    blocks: doc.blocks,
    locate: (chunks) =>
      chunks.map((chunk): ParsedChunk => ({
        text: chunk.text,
        heading_path: chunk.heading ? [chunk.heading] : [],
        start_line: lines[chunk.blocks[0]!]![0],
        end_line: lines[chunk.blocks.at(-1)!]![1],
        pages: chunk.pages,
        provenance: chunk.blocks.flatMap((i) => boxes(doc.blocks[i]!)),
      })),
  };
}

/** readSdt and chunking in one step, on this thread. */
export function parseSdt(doc: SdtDocument, counter: TokenCounter): ParsedDocument {
  const { blocks, locate, ...read } = readSdt(doc);
  return { ...read, chunks: locate(chunkBlocks(blocks, counter)) };
}

/** Zotero's [pageIndex, x1, y1, x2, y2] (bottom-left origin) as Docling's page_no and [l, t, r, b]. */
function boxes(block: SdtNode): ParsedChunk["provenance"] {
  return (block.anchor?.pageRects ?? []).map(([page, x1, y1, x2, y2]) => ({
    page_no: Math.trunc(page!) + 1,
    bbox: [x1!, y2!, x2!, y1!],
    charspan: null,
  }));
}
