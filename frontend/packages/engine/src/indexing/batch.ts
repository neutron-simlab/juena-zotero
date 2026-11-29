// A parsed paper as the ChunkBatch juena-rag's store takes (replace mode), with document.md as the
// source's artifact, following juena-rag's REVISIONS-AND-ARTIFACTS.md: artifact_format "markdown",
// artifact_hash = sha256(document.md), the revision from document_revision, line ranges on the
// chunks and no doc_item_refs (Rule 6). The pages on each chunk need the artifact named (Rule 5).

import { ChunkBatch, validate } from "@juena-zotero/rag";
import type { ParsedDocument } from "../parsing/parse.ts";

/** What the library knows about the source. */
export interface SourceFields {
  /** "zotero:<attachment key>" */
  source_id: string;
  /** juena-rag's category: "paper" or "book". */
  category: string;
  title: string | null;
  authors: string[];
}

/**
 * Validated by juena-rag's rules; throws its ValidationError otherwise (also for a paper with no
 * chunks, which replace mode refuses). `chunkFields` are the item's own chunk fields (source_uri,
 * year, publisher, and doi/venue or isbn/chapter_title by category); a paper's chunks also get their
 * heading as `section`, as the Docling indexer did.
 */
export function chunkBatch(parsed: ParsedDocument, source: SourceFields, artifactUri: string, chunkFields: Record<string, unknown>): ChunkBatch {
  return validate(ChunkBatch, {
    source: {
      ...source,
      revision: parsed.revision,
      artifact_uri: artifactUri,
      artifact_format: "markdown",
      artifact_hash: parsed.artifact_hash,
      parser: parsed.parser,
    },
    chunks: parsed.chunks.map((chunk) => ({
      ...chunk,
      ...chunkFields,
      ...(source.category === "paper" ? { section: chunk.heading_path.at(-1) ?? null } : {}),
    })),
    mode: "replace",
  });
}
