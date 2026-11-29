// juena_rag/schema/vocabulary.py: the shared words and the two derived hashes.

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";
import { ModelValueError } from "./pydantic.ts";

/** Written onto every chunk row. */
export const SCHEMA_VERSION = 1;

/** What the stored original is. The retrieval agent branches on it. */
export const ARTIFACT_FORMATS = ["docling-json", "markdown"] as const;
export type ArtifactFormat = (typeof ARTIFACT_FORMATS)[number];

/** The shape of a chunk's content, a separate axis from `category`. */
export const CHUNK_KINDS = ["text", "table", "equation", "code_block"] as const;
export type ChunkKind = (typeof CHUNK_KINDS)[number];

/** The chunk fields with a real database column. Everything else goes to `extra`. */
export const CHUNK_COLUMNS: ReadonlySet<string> = new Set(["text", "source_uri", "language", "chunk_kind", "category"]);

/**
 * A stable id for one chunk of one revision of one source: SHA-256 of the three parts joined by NUL,
 * as 64 lowercase hex characters. Deterministic, so re-ingesting updates rows instead of duplicating.
 */
export function derive_chunk_id(source_id: string, source_revision: string, chunk_index: number): string {
  return bytesToHex(sha256(utf8ToBytes([source_id, source_revision, String(chunk_index)].join("\x00"))));
}

/** SHA-256 of a chunk's text (UTF-8), for detecting that content changed. */
export function compute_content_hash(text: string): string {
  return bytesToHex(sha256(utf8ToBytes(text)));
}

/** Raise unless a start/end pair describes a range: an end alone, or an end before its start, is refused. */
export function check_range(start: number | null | undefined, end: number | null | undefined, startName: string, endName: string): void {
  const hasStart = start !== null && start !== undefined;
  const hasEnd = end !== null && end !== undefined;
  if (hasEnd && !hasStart) throw new ModelValueError(`\`${endName}\` is set but \`${startName}\` is not`);
  if (hasStart && hasEnd && start! > end!) {
    throw new ModelValueError(`\`${startName}\` (${start}) is after \`${endName}\` (${end}) -- the range is empty`);
  }
}
