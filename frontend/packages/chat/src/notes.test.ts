// Run with `npm test` (Node's built-in runner; Node strips the types).
import { test } from "node:test";
import assert from "node:assert/strict";
import { answerNoteHtml, chatNoteHtml, markdownToNoteHtml } from "./notes.ts";
import { citationsIn, lastQuestion, parseCitation } from "./transcript.ts";

test("citation links carry the page and, from a search, the passage", () => {
  assert.deepEqual(parseCitation("/api/zotero/open?item=ATT00001&page=4&chunk=12"), {
    attachmentKey: "ATT00001",
    page: 4,
    chunk: 12,
    revision: null,
  });
  assert.deepEqual(parseCitation("/api/zotero/open?item=ATT00001&page=4"), { attachmentKey: "ATT00001", page: 4, chunk: null, revision: null });
  assert.deepEqual(parseCitation("zotero://open-pdf/library/items/ATT00001?page=2"), {
    attachmentKey: "ATT00001",
    page: 2,
    chunk: null,
    revision: null,
  });
});

test("an answer's sources are its citations, each passage once", () => {
  const text =
    "A [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=3). B [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=3)" +
    " and [(Jin et al. 2025, p. 6)](/api/zotero/open?item=GLXEN4KX&page=6&chunk=40), see [docs](https://example.org).";
  const sources = citationsIn(text);
  assert.deepEqual(
    sources.map((s) => [s.label, s.citation.attachmentKey, s.citation.chunk]),
    [
      ["Smith 2020, p. 4", "ATT00001", 3],
      ["Jin et al. 2025, p. 6", "GLXEN4KX", 40],
    ],
  );
});

test("Up recalls the last question", () => {
  const msg = (role: "user" | "assistant", text: string) => ({ id: text, role, parts: [text], pending: "", steps: [] });
  assert.equal(lastQuestion([msg("user", "first"), msg("assistant", "a"), msg("user", "second"), msg("assistant", "b")]), "second");
  assert.equal(lastQuestion([]), null);
});

test("notes get Zotero's math format and zotero:// citation links", () => {
  const html = markdownToNoteHtml(
    "Energy $E = mc^2$ and\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nsee [(Smith 2020, p. 4)](/api/zotero/open?item=ATT00001&page=4&chunk=3).",
  );
  assert.match(html, /<span class="math">\$E = mc\^2\$<\/span>/);
  assert.match(html, /<pre class="math">\$\$\\int_0\^1 x\\,dx\$\$<\/pre>/);
  assert.match(html, /<a href="zotero:\/\/open-pdf\/library\/items\/ATT00001\?page=4">\(Smith 2020, p. 4\)<\/a>/);
});

test("an answer note has the question as its title, then question and answer", () => {
  const html = answerNoteHtml("> quoted text\n\nWhat <does> it mean?", "It means **this**.", "Deep · DeepSeek", new Date("2026-11-27T00:00:00Z"));
  assert.match(html, /^<h1>What &lt;does&gt; it mean\?<\/h1>/);
  assert.match(html, /<blockquote>/);
  assert.match(html, /<strong>this<\/strong>/);
  assert.match(html, /Deep · DeepSeek · 2026-11-27/);
  const chat = chatNoteHtml("Diffusion", [
    { id: "1", role: "user", parts: ["How fast?"], pending: "", steps: [] },
    { id: "2", role: "assistant", parts: ["Fast."], pending: "", steps: [], meta: "Quick" },
  ]);
  assert.match(chat, /<h1>Diffusion<\/h1>[\s\S]*How fast\?[\s\S]*<h2>Answer <em>\(Quick\)<\/em><\/h2>/);
});
