// Answers as Zotero note HTML: Markdown rendered to HTML, math in Zotero's note format
// (<span class="math">$…$</span>, <pre class="math">$$…$$</pre>), citations as zotero:// links that
// open the PDF at the page. Pure (no DOM), so `node --test` loads it.

import rehypeStringify from "rehype-stringify";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { messageText, parseCitation, type UiMessage } from "./transcript.ts";

interface HNode {
  type: string;
  tagName?: string;
  value?: string;
  properties?: Record<string, unknown>;
  children?: HNode[];
}

const classesOf = (node: HNode): string[] => {
  const value = node.properties?.className;
  return Array.isArray(value) ? value.map(String) : typeof value === "string" ? value.split(/\s+/) : [];
};

const textOf = (node: HNode): string =>
  node.type === "text" ? (node.value ?? "") : (node.children ?? []).map(textOf).join("");

/** Rewrite the tree in place: math for Zotero's note editor, citations as zotero:// links. */
function forZoteroNotes() {
  const walk = (node: HNode) => {
    for (const [i, child] of (node.children ?? []).entries()) {
      if (child.type !== "element") continue;
      if (child.tagName === "code" && classesOf(child).includes("math-inline")) {
        node.children![i] = {
          type: "element",
          tagName: "span",
          properties: { className: ["math"] },
          children: [{ type: "text", value: `$${textOf(child)}$` }],
        };
        continue;
      }
      const inner = child.children?.find((c) => c.type === "element");
      if (child.tagName === "pre" && inner?.tagName === "code" && classesOf(inner).includes("math-display")) {
        node.children![i] = {
          type: "element",
          tagName: "pre",
          properties: { className: ["math"] },
          children: [{ type: "text", value: `$$${textOf(inner)}$$` }],
        };
        continue;
      }
      if (child.tagName === "a" && typeof child.properties?.href === "string") {
        const citation = parseCitation(child.properties.href);
        if (citation) {
          child.properties.href =
            `zotero://open-pdf/library/items/${citation.attachmentKey}` + (citation.page ? `?page=${citation.page}` : "");
        }
      }
      walk(child);
    }
  };
  return (tree: HNode) => walk(tree);
}

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkRehype)
  .use(forZoteroNotes)
  .use(rehypeStringify);

/** Markdown as note HTML. */
export function markdownToNoteHtml(markdown: string): string {
  return String(processor.processSync(markdown));
}

const escapeHtml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const footer = (meta: string | undefined, when: Date) =>
  `<p><em>JüNA for Zotero${meta ? ` · ${escapeHtml(meta)}` : ""} · ${when.toISOString().slice(0, 10)}</em></p>`;

/** One question and its answer, as a note. The note's first line is its title in Zotero. */
export function answerNoteHtml(question: string, answer: string, meta?: string, when: Date = new Date()): string {
  const firstLine = question.split("\n").find((l) => l.trim() && !l.startsWith(">"))?.trim() || "JüNA answer";
  return [
    `<h1>${escapeHtml(firstLine.length > 90 ? `${firstLine.slice(0, 87)}…` : firstLine)}</h1>`,
    `<h2>Question</h2>`,
    markdownToNoteHtml(question),
    `<h2>Answer</h2>`,
    markdownToNoteHtml(answer),
    footer(meta, when),
  ].join("\n");
}

/** A whole chat as a note: each question and answer in turn. */
export function chatNoteHtml(title: string, messages: UiMessage[], when: Date = new Date()): string {
  const parts = [`<h1>${escapeHtml(title.trim() || "JüNA chat")}</h1>`];
  for (const m of messages) {
    const text = messageText(m).trim();
    if (!text) continue;
    if (m.role === "user") {
      parts.push(`<h2>Question</h2>`, markdownToNoteHtml(text));
      if (m.images?.length) parts.push(`<p><em>${m.images.length} image${m.images.length === 1 ? "" : "s"} attached</em></p>`);
    } else {
      parts.push(`<h2>Answer${m.meta ? ` <em>(${escapeHtml(m.meta)})</em>` : ""}</h2>`, markdownToNoteHtml(text));
    }
  }
  parts.push(footer(undefined, when));
  return parts.join("\n");
}
