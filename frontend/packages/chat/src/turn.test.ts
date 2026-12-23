// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ModelInfo } from "@juena-zotero/client";
import {
  buildTurn,
  formatContext,
  jobTiming,
  mentionAt,
  pickModel,
  removeMention,
  scaledSize,
  scopeFor,
  slashQuery,
} from "./turn.ts";
import { exportFilename, fromHistory, toMarkdown } from "./transcript.ts";

const paper = { kind: "paper" as const, itemKey: "PAPER001", page: 4 };
const extra = { key: "OTHER002", label: "Jin et al. 2025", title: "Search-R1" };

test("added papers join the open paper; the page only goes with it", () => {
  assert.deepEqual(scopeFor(paper, true, []), { item_keys: ["PAPER001"], page: 4 });
  assert.deepEqual(scopeFor(paper, true, [extra]), { item_keys: ["PAPER001", "OTHER002"], page: 4 });
  assert.deepEqual(scopeFor(paper, false, [extra]), { item_keys: ["OTHER002"] });
  assert.deepEqual(scopeFor(paper, false, []), { collection_key: null });
});

test("a collection scope gives way to added papers", () => {
  const collection = { kind: "collection" as const, collectionKey: "COLL0001" };
  assert.deepEqual(scopeFor(collection, true, []), { collection_key: "COLL0001" });
  assert.deepEqual(scopeFor(collection, true, [extra]), { item_keys: ["OTHER002"] });
  assert.deepEqual(scopeFor({ kind: "library" }, true, []), { collection_key: null });
});

test("turn bodies match the server contract", () => {
  const turn = buildTurn({ kind: "paper", item_key: "PAPER001" }, { item_keys: ["PAPER001"], page: 2 }, "deep", true, [
    "a",
    "b",
    "c",
    "d",
    "e",
  ]);
  assert.deepEqual(turn, {
    context: { kind: "paper", item_key: "PAPER001" },
    item_keys: ["PAPER001"],
    page: 2,
    level: "deep",
    web: true,
    image_ids: ["a", "b", "c", "d"],
  });
});

test("model choice falls back to the server default, then to any available model", () => {
  const models: ModelInfo[] = [
    { id: "ds", label: "DeepSeek", context: 900_000, vision: true, available: true },
    { id: "alias-glimmer", label: "Muse Glimmer 1.5 30B", context: 262_144, vision: true, available: true },
    { id: "gone", label: "Gone", context: 1, vision: false, available: false },
  ];
  assert.equal(pickModel(models, "alias-glimmer", "ds"), "alias-glimmer");
  assert.equal(pickModel(models, "gone", "ds"), "ds");
  assert.equal(pickModel(models, null, "missing"), "ds");
  assert.equal(formatContext(900_000), "900k");
  assert.equal(formatContext(1_048_576), "1M");
  assert.equal(formatContext(262_144), "262k");
});

test("images are scaled so the longer side is at most 1600 px", () => {
  assert.deepEqual(scaledSize(3200, 1600), { width: 1600, height: 800 });
  assert.deepEqual(scaledSize(800, 600), { width: 800, height: 600 });
  assert.deepEqual(scaledSize(1000, 4000), { width: 400, height: 1600 });
});

test("@mentions and / commands are recognised where they are typed", () => {
  assert.deepEqual(mentionAt("compare with @sear", 18), { query: "sear", start: 13 });
  assert.deepEqual(mentionAt("@", 1), { query: "", start: 0 });
  assert.equal(mentionAt("mail me@host", 12), null);
  assert.equal(removeMention("compare with @sear and", 13, 18), "compare with and");
  assert.equal(slashQuery("/sum"), "sum");
  assert.equal(slashQuery("/"), "");
  assert.equal(slashQuery("/sum it"), null);
});

test("job timing shows elapsed time and, once two PDFs are done, the time left", () => {
  const now = Date.parse("2026-11-27T12:10:00Z");
  const status = {
    state: "running" as const,
    collection_key: null,
    done: 10,
    total: 30,
    current: null,
    errors: [],
    started_at: "2026-11-27T12:00:00Z",
  };
  assert.deepEqual(jobTiming(status, now), { elapsed: "10 min", left: "20 min" });
  assert.deepEqual(jobTiming({ ...status, done: 1 }, now), { elapsed: "10 min", left: null });
  assert.equal(jobTiming({ ...status, started_at: null }, now), null);
});

test("history shows attached images and the answering model", () => {
  const messages = fromHistory(
    [
      {
        type: "human",
        content: "What does this figure show?",
        custom_data: { attachments: [{ name: "fig.png", upload_id: "u1", media_type: "image/png" }] },
      },
      { type: "ai", content: "A phase diagram.", response_metadata: { model_name: "ds" } },
    ],
    { imageUrl: (id) => `/api/zotero/uploads/${id}`, modelLabel: (id) => (id === "ds" ? "DeepSeek" : id) },
  );
  assert.deepEqual(messages[0].images, [{ src: "/api/zotero/uploads/u1", name: "fig.png" }]);
  assert.equal(messages[1].meta, "DeepSeek");
});

test("export writes the conversation as Markdown", () => {
  const md = toMarkdown(
    "Diffusion in water",
    [
      { id: "1", role: "user", parts: ["How fast?"], pending: "", steps: [] },
      { id: "2", role: "assistant", parts: ["Fast [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4)."], pending: "", steps: [], meta: "Quick · DeepSeek" },
    ],
    new Date("2026-11-27T00:00:00Z"),
  );
  assert.match(md, /^# Diffusion in water\n/);
  assert.match(md, /## You\n\nHow fast\?/);
  assert.match(md, /## JüNA \(Quick · DeepSeek\)\n\nFast/);
  assert.equal(exportFilename("Diffusion in water: QENS?"), "diffusion-in-water-qens.md");
});
