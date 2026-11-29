// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { indexMark, pillText, sameState } from "./logic.ts";

test("the index column marks indexed, skipped and waiting papers", () => {
  assert.equal(indexMark({ state: "indexed" }, true), "●");
  assert.equal(indexMark({ state: "skipped", pages: 626 }, true), "⏭");
  assert.equal(indexMark(undefined, true), "○");
  assert.equal(indexMark(undefined, false), "");
});

test("index snapshots compare by state", () => {
  const a = { A: { state: "indexed" as const } };
  assert.equal(sameState(a, { A: { state: "indexed" } }), true);
  assert.equal(sameState(a, { A: { state: "skipped", pages: 9 } }), false);
  assert.equal(sameState(a, {}), false);
});

test("the progress pill counts PDFs", () => {
  assert.equal(pillText(83, 130), "Indexing 83/130");
  assert.equal(pillText(0, 0), "Indexing…");
});
