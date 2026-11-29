// The agent's six read-only library tools: the five of the Python version
// (src/juena_for_zotero/agent/tools.py, modelled on llm-for-zotero's read tools), and library_survey,
// which finds the relevant papers for questions across many. They return ready-made `cite` links;
// the system prompt tells the model to copy them, never to build its own.

import { type ToolLabel, code, describe, quote } from "@juena-zotero/core";
import { type SearchHit, type SearchResult, type SqliteStore, source_of } from "@juena-zotero/rag";
import { tool } from "langchain";
import { z } from "zod";
import type { DocumentFiles } from "../indexing/documents.ts";
import { storedRevisions } from "../indexing/indexer.ts";
import { selectTargets } from "../indexing/job.ts";
import { ItemNotFoundError, type Library, type PdfTarget, targetSourceId } from "../library/library.ts";
import { type ItemData, authors, is_pdf, label, label_from, year } from "../library/metadata.ts";
import { cite } from "./citations.ts";
import { scopeOf } from "./runContext.ts";
import { type Scope, scopeKind } from "./scope.ts";

export const MAX_PAPER_CHARS = 12_000;
/** library_survey: passages compared by vector (each paper's best one is reranked), papers returned, passage length. */
export const SURVEY_CANDIDATES = 200;
export const MAX_SURVEY_PAPERS = 30;
export const SURVEY_PASSAGE_CHARS = 600;
export const MAX_NOTE_CHARS = 2_000;
const TAG = /<[^>]+>/g;

/** The activity line the UI shows while a tool runs. */
export const TOOL_LABELS: Record<string, ToolLabel> = {
  list_collections: () => describe("List your Zotero collections"),
  library_search: (a) => describe("Search your library", quote(a.text), ": "),
  library_read: (a) => describe("Read Zotero item", code(a.item_key)),
  library_retrieve: (a) => describe("Search your papers", quote(a.query), ": "),
  library_survey: (a) => describe("Find papers about", quote(a.query), ": "),
  paper_read: (a) => describe("Read paper", code(a.item_key)),
  web_search: (a) => describe("Search the web", quote(a.query), ": "),
  web_read: (a) => describe("Read web page", code(a.url)),
  ask_user: (a) => describe("Asking you", quote(a.question), ": "),
};

function htmlToText(html: string, limit: number): string {
  const text = html.replace(TAG, " ").replace(/\s+/g, " ").trim();
  return [...text].length <= limit ? text : `${[...text].slice(0, limit).join("")} …`;
}

const unknownItem = (key: string) => ({ error: `No item with key ${key} in the library. Find the right key with library_search.` });
const str = (data: ItemData, field: string) => (typeof data[field] === "string" && data[field] ? (data[field] as string) : null);
const titleOf = (data: ItemData) => str(data, "title");

async function tryItem(library: Library, key: string): Promise<ItemData | null> {
  try {
    return await library.item(key);
  } catch (error) {
    if (error instanceof ItemNotFoundError) return null;
    throw error;
  }
}

/** The text of the pages of a document.md, and its outline (headings with their pages). */
const PAGE_MARKER = /^<!-- page (\d+) -->$/;
function pagesOf(markdown: string): Map<number, string[]> {
  const pages = new Map<number, string[]>();
  let page = 0;
  for (const line of markdown.split("\n")) {
    const marker = PAGE_MARKER.exec(line);
    if (marker) {
      page = Number(marker[1]);
      continue;
    }
    if (!pages.has(page)) pages.set(page, []);
    pages.get(page)!.push(line);
  }
  return pages;
}

export interface ToolDeps {
  library: Library;
  store: SqliteStore;
  files: DocumentFiles;
}

export function makeTools({ library, store, files }: ToolDeps) {
  /**
   * PDFs to search (the given items, else the scope's; null for the whole library), and unknown keys.
   * A model can pass a key that is not in the library (misremembered or made up); those are left out
   * and reported instead of failing the whole search.
   */
  async function scopeTargets(itemKeys: string[] | null | undefined, scope: Scope): Promise<[PdfTarget[] | null, string[]]> {
    const keys = itemKeys?.length ? itemKeys : scope.item_keys;
    const unknown: string[] = [];
    for (const key of keys) if (!(await tryItem(library, key))) unknown.push(key);
    const known = keys.filter((k) => !unknown.includes(k));
    if (known.length || (!keys.length && scopeKind(scope) !== "library")) return [await selectTargets(library, scope.collection_key, known), unknown];
    return [keys.length ? [] : null, unknown];
  }

  const listCollections = tool(async () => ({ collections: await library.collections() }), {
    name: "list_collections",
    description: "List the Zotero collections: key, name, parent collection key and item count.",
    schema: z.object({}),
  });

  const librarySearch = tool(
    async ({ text, collection_key, limit }, runtime) => {
      const scope = collection_key || scopeOf(runtime).collection_key;
      const items = await library.topItems({ collectionKey: scope, text, limit: Math.max(1, Math.min(limit, 50)) });
      const revisions = await storedRevisions(store);
      const pdfs = new Map<string, PdfTarget[]>();
      for (const target of await library.pdfTargets(items)) pdfs.set(target.item.key, [...(pdfs.get(target.item.key) ?? []), target]);
      return {
        scope: scope || "whole library",
        items: items.map((item) => ({
          key: item.key,
          label: label(item),
          title: titleOf(item),
          item_type: item.itemType,
          doi: str(item, "DOI"),
          has_pdf: Boolean(pdfs.get(item.key)?.length),
          indexed: (pdfs.get(item.key) ?? []).some((t) => revisions.has(targetSourceId(t))),
        })),
      };
    },
    {
      name: "library_search",
      description:
        "Find items by title, creator, year, tags or full text (Zotero's own search).\n\n" +
        "Searches the conversation's collection unless collection_key is given; otherwise the whole library, also when " +
        'the conversation is about one paper. Use it for catalogue questions ("which papers by X", "what is in this ' +
        'collection") and to find item keys. It matches words in titles, authors, tags and text; it cannot tell which ' +
        "papers are about a topic, so use library_survey for that.",
      schema: z.object({
        text: z.string().nullable().optional(),
        collection_key: z.string().nullable().optional(),
        limit: z.number().int().default(20),
      }),
    },
  );

  const libraryRead = tool(
    async ({ item_key, sections }) => {
      const wanted = new Set(sections?.length ? sections : ["metadata", "notes", "annotations", "attachments"]);
      const item = await tryItem(library, item_key);
      if (!item) return unknownItem(item_key);
      const out: Record<string, unknown> = { key: item_key, label: label(item) };
      if (wanted.has("metadata")) {
        out.metadata = {
          title: titleOf(item),
          item_type: item.itemType,
          authors: authors(item),
          year: year(item),
          publication: str(item, "publicationTitle") ?? str(item, "bookTitle"),
          doi: str(item, "DOI"),
          url: str(item, "url"),
          abstract: htmlToText(str(item, "abstractNote") ?? "", MAX_NOTE_CHARS),
          tags: ((item.tags as { tag: string }[] | undefined) ?? []).map((t) => t.tag),
        };
      }
      const children = await library.children(item_key);
      if (wanted.has("notes")) {
        out.notes = children.filter((c) => c.itemType === "note").map((c) => htmlToText(str(c, "note") ?? "", MAX_NOTE_CHARS));
      }
      const pdfs = children.filter(is_pdf);
      if (wanted.has("attachments")) {
        const revisions = await storedRevisions(store);
        out.attachments = children
          .filter((c) => c.itemType === "attachment")
          .map((c) => ({ key: c.key, title: titleOf(c), content_type: str(c, "contentType"), indexed: revisions.has(`zotero:${c.key}`) }));
      }
      if (wanted.has("annotations")) {
        const notes: unknown[] = [];
        for (const pdf of pdfs) {
          for (const note of await library.children(pdf.key)) {
            if (note.itemType !== "annotation") continue;
            notes.push({
              type: note.annotationType ?? null,
              text: str(note, "annotationText"),
              comment: str(note, "annotationComment"),
              page: str(note, "annotationPageLabel"),
              color: note.annotationColor ?? null,
            });
          }
        }
        out.annotations = notes.slice(0, 50);
      }
      return out;
    },
    {
      name: "library_read",
      description: "Read one item: its metadata and abstract, child notes, PDF annotations and attachments.",
      schema: z.object({
        item_key: z.string(),
        sections: z.array(z.enum(["metadata", "notes", "annotations", "attachments"])).nullable().optional(),
      }),
    },
  );

  const NONE_KNOWN = "None of these item keys is in the library. Find the right keys with library_search.";
  const NONE_INDEXED = "No paper in scope is indexed yet; ask the user to press Index for these papers.";

  /** The indexed sources to search (null: the whole library), papers in scope not indexed yet, unknown keys. */
  async function indexedScope(itemKeys: string[] | null | undefined, scope: Scope) {
    const [targets, unknown] = await scopeTargets(itemKeys, scope);
    if (unknown.length && !targets?.length) return { kind: "unknown" as const, unknown };
    const revisions = await storedRevisions(store);
    if (targets === null) return { kind: "ok" as const, sources: null, notIndexed: [] as string[], unknown };
    const sources = targets.filter((t) => revisions.has(targetSourceId(t))).map(targetSourceId);
    const notIndexed = targets.filter((t) => !revisions.has(targetSourceId(t))).map((t) => `${label(t.item)}: ${titleOf(t.item) ?? ""}`);
    if (!sources.length) return { kind: "none" as const, notIndexed };
    return { kind: "ok" as const, sources, notIndexed, unknown };
  }

  /** A search hit as the agent sees it, with its ready-made cite link. */
  function passageOf(result: SearchResult, hit: SearchHit) {
    const source = source_of(result, hit);
    const extra = (hit.extra ?? {}) as { pages?: number[]; year?: number | null; heading_path?: string[] };
    const pages = extra.pages ?? [];
    return {
      cite: cite(label_from(source.authors, extra.year ?? null), hit.source_id.replace(/^zotero:/, ""), pages[0] ?? null, hit.chunk_index),
      title: source.title,
      item_key: (hit.source_uri ?? "").split("/").at(-1) || null,
      section: (extra.heading_path ?? []).join(" > ") || null,
      pages,
      text: hit.text,
    };
  }

  const libraryRetrieve = tool(
    async ({ query, item_keys, top_n }, runtime) => {
      const scope = scopeOf(runtime);
      const found = await indexedScope(item_keys, scope);
      if (found.kind === "unknown") return { passages: [], unknown_keys: found.unknown, note: NONE_KNOWN };
      if (found.kind === "none") return { passages: [], not_indexed: found.notIndexed.slice(0, 20), note: NONE_INDEXED };
      const result = await store.search(query, { sources: found.sources, categories: ["paper", "book"], rerank: true, n: Math.max(1, Math.min(top_n, 15)) }, runtime?.signal);
      return {
        scope: item_keys?.length ? "the given items" : scope.description,
        passages: result.hits.map((hit) => passageOf(result, hit)),
        not_indexed: found.notIndexed.slice(0, 20),
        unknown_keys: found.unknown,
        rerank_error: result.rerank_error,
      };
    },
    {
      name: "library_retrieve",
      description:
        "Search the text of the indexed PDFs for passages that answer a question.\n\n" +
        "Searches the conversation's scope (its paper, its collection or the whole library), or only item_keys when " +
        "given. Each passage carries a `cite` link: copy it exactly after any sentence it supports. Also lists papers " +
        "in scope that are not indexed yet.",
      schema: z.object({
        query: z.string(),
        item_keys: z.array(z.string()).nullable().optional(),
        top_n: z.number().int().default(8),
      }),
    },
  );

  const librarySurvey = tool(
    async ({ query, item_keys, top_n }, runtime) => {
      const scope = scopeOf(runtime);
      const found = await indexedScope(item_keys, scope);
      if (found.kind === "unknown") return { papers: [], unknown_keys: found.unknown, note: NONE_KNOWN };
      if (found.kind === "none") return { papers: [], not_indexed: found.notIndexed.slice(0, 20), note: NONE_INDEXED };
      // The same two-stage vector search, with many more candidates and no reranking of passages...
      const result = await store.search(query, { sources: found.sources, categories: ["paper", "book"], k: SURVEY_CANDIDATES, n: SURVEY_CANDIDATES, rerank: false }, runtime?.signal);
      // ...grouped by paper: each paper's closest passage, and how many of its passages are among the candidates.
      const papers = new Map<string, { best: SearchHit; matches: number }>();
      for (const hit of result.hits) {
        const paper = papers.get(hit.source_id);
        if (paper) paper.matches++;
        else papers.set(hit.source_id, { best: hit, matches: 1 });
      }
      let ranked = [...papers.values()].slice(0, Math.max(1, Math.min(top_n, MAX_SURVEY_PAPERS)));
      // Only each paper's best passage is reranked, to order the papers.
      let rerankError: string | null = null;
      if (store.reranker && ranked.length > 1) {
        try {
          const order = (await store.reranker.rerank(query, ranked.map((p) => p.best.text), ranked.length, runtime?.signal)).map(([i]) => i).filter((i) => ranked[i]);
          // Papers the reranker did not return keep their vector order, after the reranked ones.
          ranked = [...order.map((i) => ranked[i]!), ...ranked.filter((_, i) => !order.includes(i))];
        } catch (error) {
          if (runtime?.signal?.aborted) throw error;
          rerankError = error instanceof Error ? error.message : String(error);
        }
      }
      return {
        scope: item_keys?.length ? "the given items" : scope.description,
        papers: ranked.map(({ best, matches }) => {
          const passage = passageOf(result, best);
          const text = [...passage.text];
          return { ...passage, text: text.length > SURVEY_PASSAGE_CHARS ? `${text.slice(0, SURVEY_PASSAGE_CHARS).join("")} …` : passage.text, matching_passages: matches };
        }),
        not_indexed: found.notIndexed.slice(0, 20),
        unknown_keys: found.unknown,
        rerank_error: rerankError,
        note: "Read the papers you need with library_retrieve (pass their item_keys) or paper_read.",
      };
    },
    {
      name: "library_survey",
      description:
        "Find which indexed papers are about a topic: one search over the text of the PDFs in scope, answered " +
        "per paper (best first), each with its closest passage, its `cite` link and how many of its passages " +
        "matched. Use it first for questions across many papers (a collection or the whole library), then read " +
        "the papers you need with library_retrieve or paper_read.",
      schema: z.object({
        query: z.string(),
        item_keys: z.array(z.string()).nullable().optional(),
        top_n: z.number().int().default(20),
      }),
    },
  );

  const paperRead = tool(
    async ({ item_key, mode, pages }) => {
      const item = await tryItem(library, item_key);
      if (!item) return unknownItem(item_key);
      const revisions = await storedRevisions(store);
      const target = (await library.pdfTargets([item])).find((t) => revisions.has(targetSourceId(t)));
      if (!target) return { error: "This item has no indexed PDF; ask the user to press Index for it." };
      const sourceId = targetSourceId(target);
      const markdown = await files.read(sourceId, revisions.get(sourceId)!);
      // Replaced since the search found it: the agent searches again (juena-rag's stale_revision).
      if (markdown === null) return { error: "This paper was re-indexed meanwhile; search it again with library_retrieve." };
      const byPage = pagesOf(markdown);
      const itemLabel = label(item);
      if (mode === "outline") {
        const outline: { heading: string; page: number | null }[] = [];
        for (const [page, lines] of byPage) {
          for (const line of lines) if (line.startsWith("# ")) outline.push({ heading: line.slice(2), page: page || null });
        }
        return { label: itemLabel, pages: Math.max(0, ...byPage.keys()), outline: outline.slice(0, 200) };
      }
      const chosen = [...new Set(pages ?? [])].sort((a, b) => a - b).slice(0, 5);
      if (!chosen.length) return { error: "Give the pages to read, e.g. pages=[3, 4]." };
      let text = chosen.map((p) => `--- page ${p} ---\n${(byPage.get(p) ?? []).join("\n").trim()}`).join("\n\n");
      if (text.length > MAX_PAPER_CHARS) text = `${text.slice(0, MAX_PAPER_CHARS)}\n… (truncated)`;
      return { label: itemLabel, cites: Object.fromEntries(chosen.map((p) => [String(p), cite(itemLabel, target.attachmentKey, p)])), text };
    },
    {
      name: "paper_read",
      description:
        "Read an indexed paper: its outline (headings with pages), or the text of chosen pages.\n\n" +
        "Use it to look around a passage that library_retrieve found. At most five pages per call; each page comes " +
        "with its own `cite` link.",
      schema: z.object({
        item_key: z.string(),
        mode: z.enum(["outline", "pages"]).default("outline"),
        pages: z.array(z.number().int()).nullable().optional(),
      }),
    },
  );

  return [listCollections, librarySearch, libraryRead, libraryRetrieve, librarySurvey, paperRead];
}
