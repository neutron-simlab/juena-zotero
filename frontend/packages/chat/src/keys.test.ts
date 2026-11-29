// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { nextIndex } from "./keys.ts";

test("arrow keys move one item and wrap around", () => {
  assert.equal(nextIndex("ArrowRight", 0, 3), 1);
  assert.equal(nextIndex("ArrowDown", 2, 3), 0);
  assert.equal(nextIndex("ArrowLeft", 0, 3), 2);
  assert.equal(nextIndex("ArrowUp", 1, 3), 0);
});

test("Home and End go to the first and last item", () => {
  assert.equal(nextIndex("Home", 2, 3), 0);
  assert.equal(nextIndex("End", 0, 3), 2);
});

test("from no item, forward starts at the first and back at the last", () => {
  assert.equal(nextIndex("ArrowDown", -1, 3, "vertical"), 0);
  assert.equal(nextIndex("ArrowUp", -1, 3, "vertical"), 2);
});

test("only the axis's own arrows move", () => {
  assert.equal(nextIndex("ArrowDown", 0, 3, "horizontal"), null);
  assert.equal(nextIndex("ArrowRight", 0, 3, "vertical"), null);
  assert.equal(nextIndex("ArrowRight", 0, 3, "horizontal"), 1);
});

test("other keys and empty groups do nothing", () => {
  assert.equal(nextIndex("Enter", 0, 3), null);
  assert.equal(nextIndex("a", 0, 3), null);
  assert.equal(nextIndex("ArrowDown", -1, 0), null);
});
