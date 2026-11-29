import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { document_revision, pyJsonDumps } from "./revision.ts";

const fixture = (name: string) => JSON.parse(readFileSync(new URL(`../../../fixtures/${name}`, import.meta.url), "utf8"));
const bytes = (s: string) => new TextEncoder().encode(s);

test("document_revision matches the recipe computed in Python", () => {
  const cases = fixture("document_revision.json") as { markdown: string; chunking: Record<string, unknown>; revision: string }[];
  assert.ok(cases.length > 0);
  for (const c of cases) assert.equal(document_revision(bytes(c.markdown), c.chunking), c.revision, JSON.stringify(c));
});

test("document_revision: one changed byte or setting changes it, 16 lowercase hex", () => {
  const settings = { max_tokens: 512 };
  const base = document_revision(bytes("# Title\n\nText.\n"), settings);
  assert.match(base, /^[0-9a-f]{16}$/);
  assert.equal(document_revision(bytes("# Title\n\nText.\n"), { max_tokens: 512 }), base);
  assert.notEqual(document_revision(bytes("# Title\n\nText!\n"), settings), base);
  assert.notEqual(document_revision(bytes("# Title\n\nText.\n"), { max_tokens: 513 }), base);
});

test("pyJsonDumps writes what Python's json.dumps writes", () => {
  // Expected values from Python 3: json.dumps(v, sort_keys=True, separators=(",", ":"))
  assert.equal(pyJsonDumps({ b: 1, a: [1, "ü"], c: { z: null, y: true } }), '{"a":[1,"\\u00fc"],"b":1,"c":{"y":true,"z":null}}');
  assert.equal(pyJsonDumps("🧪\x7f\x00\n\"\\"), '"\\ud83e\\uddea\\u007f\\u0000\\n\\"\\\\"');
  assert.equal(pyJsonDumps({ "\u{1F600}": 1, "￿": 2 }), '{"\\uffff":2,"\\ud83d\\ude00":1}');
  assert.throws(() => pyJsonDumps(1.5), TypeError);
});
