import assert from "node:assert/strict";
import { test } from "node:test";
import { ValidationError, document_revision, dump } from "@juena-zotero/rag";
import { chunkBatch } from "../indexing/batch.ts";
import { documentMarkdown } from "./document.ts";
import { CHUNKING, parseSdt } from "./parse.ts";
import type { SdtDocument, SdtNode } from "./sdt.ts";

const block = (type: string, text: string, page: number, extra: Partial<SdtNode> = {}): SdtNode => ({
  type,
  anchor: { pageRects: [[page - 1, 10, 100, 200, 120]] },
  content: [{ text }],
  ...extra,
});
const blocks: SdtNode[] = [
  block("heading", "Title", 1),
  block("paragraph", "Running header", 1, { flowClass: "excluded" }),
  block("paragraph", "First  paragraph.", 1),
  block("image", "text in a figure", 1),
  { type: "list", anchor: { pageRects: [[2, 10, 100, 200, 120]] }, content: [{ type: "listitem", content: [{ text: "one" }] }, { type: "listitem", content: [{ text: "two" }] }] },
  block("heading", "References", 3),
  block("paragraph", "[1] Someone. A paper.", 3),
];
// Counts characters: enough to exercise the rules without the 11 MB tokenizer.
const counter = { count: (s: string) => s.length };

test("document.md: reading order, page markers, headings, kept blocks only, line ranges", () => {
  const { markdown, lines } = documentMarkdown(blocks);
  assert.equal(
    markdown,
    ["<!-- page 1 -->", "", "# Title", "", "First paragraph.", "", "<!-- page 3 -->", "", "one", "two", "", "# References", "", "[1] Someone. A paper.", ""].join("\n"),
  );
  assert.deepEqual(lines, [[3, 3], null, [5, 5], null, [9, 10], [12, 12], [14, 14]]);
});

test("parseSdt: chunks point into document.md; revision, hash and parser follow juena-rag's recipe", () => {
  const doc: SdtDocument = { metadata: { processor: { type: "pdf", version: 14 } }, catalog: { pages: [] }, blocks };
  const parsed = parseSdt(doc, counter);
  assert.equal(parsed.parser, "zotero-sdt/pdf-14");
  assert.equal(parsed.revision, document_revision(parsed.markdown, CHUNKING));
  assert.match(parsed.artifact_hash, /^[0-9a-f]{64}$/);
  // References are in document.md but not chunked.
  assert.deepEqual(parsed.chunks, [
    {
      text: "Title\nFirst paragraph.\none\ntwo",
      heading_path: ["Title"],
      start_line: 5,
      end_line: 10,
      pages: [1, 3],
      provenance: [
        { page_no: 1, bbox: [10, 120, 200, 100], charspan: null },
        { page_no: 3, bbox: [10, 120, 200, 100], charspan: null },
      ],
    },
  ]);

  const batch = chunkBatch(parsed, { source_id: "zotero:ABCD1234", category: "paper", title: "T", authors: ["Doe, J"] }, "file:///d/document.md", {
    source_uri: "zotero://select/library/items/ITEM1234",
    year: 2020,
  });
  assert.equal(batch.mode, "replace");
  const out = dump(batch) as { source: Record<string, unknown>; chunks: Record<string, unknown>[] };
  assert.equal(out.source.artifact_format, "markdown");
  assert.equal(out.source.revision, parsed.revision);
  assert.equal(out.chunks[0]!.category, "paper");
  assert.equal(out.chunks[0]!.section, "Title");
  assert.deepEqual(out.chunks[0]!.doc_item_refs, []);

  // A paper with no text: replace mode refuses an empty batch.
  const empty = parseSdt({ ...doc, blocks: [] }, counter);
  assert.throws(() => chunkBatch(empty, { source_id: "zotero:ABCD1234", category: "paper", title: null, authors: [] }, "file:///d/document.md", {}), ValidationError);
});
