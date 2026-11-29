// parseSdt and chunkBatch on a real library (local only, like chunker.parity.test.ts: needs
// juena-for-zotero/.data/parity and the bundled tokenizer). Every paper must give a batch juena-rag's
// rules accept, and every chunk's start_line..end_line must hold its text.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chunkBatch } from "../indexing/batch.ts";
import { parseSdt } from "./parse.ts";
import { QWEN3_TOKENIZER, tokenCounter } from "./tokenizer.ts";

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const packs = `${root}.data/parity/sdt/packs/`;
const tok = `${root}frontend/apps/zotero/.cache/${QWEN3_TOKENIZER.repo.replace("/", "--")}@${QWEN3_TOKENIZER.revision}/`;
const present = existsSync(packs) && existsSync(`${tok}tokenizer.json`);
const PAGE_MARKER = /^<!-- page \d+ -->$/;
const flat = (s: string) => s.replace(/\s+/gu, " ").trim();

test("every paper of the library gives a valid batch whose line ranges hold the chunks", { skip: !present && "no .data/parity or tokenizer cache" }, () => {
  const counter = tokenCounter(JSON.parse(readFileSync(`${tok}tokenizer.json`, "utf8")), JSON.parse(readFileSync(`${tok}tokenizer_config.json`, "utf8")));
  const files = readdirSync(packs).filter((f) => f.endsWith(".json")).sort();
  assert.equal(files.length, 223);
  const problems: string[] = [];
  let chunks = 0;
  for (const file of files) {
    const key = file.replace(/^sdt-|\.json$/g, "");
    const parsed = parseSdt(JSON.parse(readFileSync(`${packs}${file}`, "utf8")), counter);
    const lines = new TextDecoder().decode(parsed.markdown).split("\n");
    const source = { source_id: `zotero:${key}`, category: "paper", title: key, authors: [] };
    try {
      const batch = chunkBatch(parsed, source, `file:///juena/documents/zotero:${key}/${parsed.revision}/document.md`, {
        source_uri: `zotero://select/library/items/${key}`,
      });
      chunks += batch.chunks.length;
    } catch (error) {
      problems.push(`${key}: ${error instanceof Error ? error.message : error}`);
    }
    parsed.chunks.forEach((chunk, i) => {
      const body = chunk.heading_path.length ? chunk.text.slice(chunk.text.indexOf("\n") + 1) : chunk.text;
      // The text between, page markers aside (a chunk can run across a page).
      const region = lines.slice(chunk.start_line - 1, chunk.end_line).filter((l) => !PAGE_MARKER.test(l)).join("\n");
      if (chunk.start_line > chunk.end_line || chunk.end_line > lines.length || !flat(region).includes(flat(body))) {
        problems.push(`${key} chunk ${i}: lines ${chunk.start_line}-${chunk.end_line} do not hold its text`);
      }
    });
  }
  assert.deepEqual(problems.slice(0, 10), [], `${problems.length} problems`);
  console.log(`${files.length} papers, ${chunks} chunks in valid batches`);
});
