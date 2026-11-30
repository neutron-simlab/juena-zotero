// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { highlightPassages } from "./zotero.ts";

const passage = {
  attachment_key: "ATT00001", item_key: "ITEM0001", title: "Paper", label: "Smith 2020", page: 4,
  rects: [[108, 631.5, 504, 662.4]] as [number, number, number, number][],
  text: "Results\nDiffusion was measured.", quote: "Diffusion was measured.", section: "Results",
  page_height: 792, sort_index: "00003|000000|00129",
};

function fakeZotero() {
  const saved: Record<string, unknown>[] = [];
  const opened: unknown[] = [];
  const annotations: { annotationType: string; annotationPosition: string }[] = [];
  const attachment = { id: 7, key: "ATT00001", getAnnotations: () => annotations };
  const Zotero = {
    Libraries: { userLibraryID: 1 },
    Items: { getByLibraryAndKey: (_lib: number, key: string) => (key === "ATT00001" ? attachment : false) },
    Annotations: {
      saveFromJSON: async (_att: unknown, json: Record<string, unknown>) => {
        saved.push(json);
        annotations.push({ annotationType: json.type as string, annotationPosition: JSON.stringify(json.position) });
      },
    },
    DataObjectUtilities: { generateKey: () => "NEWKEY01" },
    Reader: { open: async (id: number, location: unknown) => opened.push([id, location]) },
    getMainWindow: () => null,
    logError: () => {},
  };
  (globalThis as unknown as { window: unknown }).window = { Zotero, focus: () => {} };
  return { saved, opened };
}

test("cited passages become tagged yellow highlights, once, and the first one is opened", async () => {
  const { saved, opened } = fakeZotero();
  const load = async () => passage;
  const citations = [
    { attachmentKey: "ATT00001", page: 4, chunk: 41, revision: "r1" },
    { attachmentKey: "NOTHERE1", page: 2, chunk: 3, revision: "r1" }, // not in this library
    { attachmentKey: "ATT00001", page: 4, chunk: null, revision: null }, // no passage named
  ];

  assert.deepEqual(await highlightPassages(citations, load), { created: 1, existing: 0, missing: 2, changed: 0 });
  assert.equal(saved.length, 1);
  const json = saved[0];
  assert.equal(json.type, "highlight");
  assert.equal(json.text, "Diffusion was measured.");
  assert.equal(json.color, "#ffd400");
  assert.equal(json.pageLabel, "4");
  assert.equal(json.sortIndex, "00003|000000|00129");
  assert.deepEqual(json.position, { pageIndex: 3, rects: passage.rects });
  assert.deepEqual(json.tags, [{ name: "JüNA" }]);
  assert.deepEqual(opened, [[7, { position: { pageIndex: 3, rects: passage.rects } }]]);

  // The same passage again: already highlighted, so nothing is added.
  assert.deepEqual(await highlightPassages([citations[0]], load), { created: 0, existing: 1, missing: 0, changed: 0 });
  assert.equal(saved.length, 1);
});

test("a passage from a paper re-indexed since the answer is left alone, not highlighted elsewhere", async () => {
  const { saved, opened } = fakeZotero();
  const revisions: (string | null | undefined)[] = [];
  const load = async (_key: string, _chunk: number, revision?: string | null) => {
    revisions.push(revision);
    throw Object.assign(new Error("re-indexed"), { status: 409 });
  };
  const citations = [{ attachmentKey: "ATT00001", page: 4, chunk: 41, revision: "old0rev1" }];
  assert.deepEqual(await highlightPassages(citations, load), { created: 0, existing: 0, missing: 0, changed: 1 });
  assert.deepEqual(revisions, ["old0rev1"]); // the citation's revision was checked
  assert.deepEqual([saved, opened], [[], []]);
});
