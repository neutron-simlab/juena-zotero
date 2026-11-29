// Chunker parity on a real library (local only: needs juena-for-zotero/.data/parity and the bundled
// tokenizer in apps/zotero/.cache, made by the plugin's build). The TypeScript chunker must give the
// reference chunker's chunks (.data/parity/sdt/sdt_chunks.jsonl) for all 223 papers: same count, text,
// heading and pages.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { chunkBlocks } from "./chunker.ts";
import { QWEN3_TOKENIZER, tokenCounter } from "./tokenizer.ts";

const root = fileURLToPath(new URL("../../../../../", import.meta.url));
const sdt = `${root}.data/parity/sdt/`;
const tok = `${root}frontend/apps/zotero/.cache/${QWEN3_TOKENIZER.repo.replace("/", "--")}@${QWEN3_TOKENIZER.revision}/`;
const present = existsSync(`${sdt}sdt_chunks.jsonl`) && existsSync(`${tok}tokenizer.json`);

test("identical chunks to the reference chunker on all 223 papers", { skip: !present && "no .data/parity or tokenizer cache" }, () => {
  const counter = tokenCounter(JSON.parse(readFileSync(`${tok}tokenizer.json`, "utf8")), JSON.parse(readFileSync(`${tok}tokenizer_config.json`, "utf8")));
  const expected = new Map<string, { heading: string | null; pages: number[]; text: string }[]>();
  for (const line of readFileSync(`${sdt}sdt_chunks.jsonl`, "utf8").trim().split("\n")) {
    const c = JSON.parse(line);
    expected.set(c.source_id, [...(expected.get(c.source_id) ?? []), c]);
  }
  const packs = readdirSync(`${sdt}packs`).filter((f) => f.endsWith(".json")).sort();
  assert.equal(packs.length, 223);
  const problems: string[] = [];
  let chunks = 0;
  for (const file of packs) {
    const sourceId = `zotero:${file.replace(/^sdt-|\.json$/g, "")}`;
    const got = chunkBlocks(JSON.parse(readFileSync(`${sdt}packs/${file}`, "utf8")).blocks, counter);
    const want = expected.get(sourceId) ?? [];
    chunks += got.length;
    if (got.length !== want.length) {
      problems.push(`${sourceId}: ${got.length} chunks, reference ${want.length}`);
      continue;
    }
    got.forEach((c, i) => {
      const w = want[i]!;
      if (c.text !== w.text || c.heading !== w.heading || JSON.stringify(c.pages) !== JSON.stringify(w.pages)) {
        problems.push(`${sourceId} chunk ${i}: ${c.text !== w.text ? "text" : c.heading !== w.heading ? "heading" : "pages"} differs`);
      }
    });
  }
  assert.deepEqual(problems.slice(0, 20), [], `${problems.length} differences`);
  assert.equal(chunks, 12_898);
});
