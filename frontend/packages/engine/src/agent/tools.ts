// The agent's six read-only library tools: the five of the Python version
// (src/juena_for_zotero/agent/tools.py, modelled on llm-for-zotero's read tools), and library_survey,
// which finds the relevant papers for questions across many. They return ready-made `cite` links;
// the system prompt tells the model to copy them, never to build its own.
//
// Every one of them stays inside the chat's scope (ScopeGuard): its papers, its collection or the
// whole library, plus papers the user allowed in this chat with request_access (access.ts).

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
import { LIBRARY, type Scope, scopeKind } from "./scope.ts";
import { type ScopeApprovals, ScopeGuard, memoryApprovals } from "./scopeGuard.ts";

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
  request_access: () => describe("Asking you to allow another paper"),
};

function htmlToText(html: string, limit: number): string {
  const text = html.replace(TAG, " ").replace(/\s+/g, " ").trim();
  return [...text].length <= limit ? text : `${[...text].slice(0, limit).join("")} …`;
}

const unknownItem = (key: string) => ({ error: `No item with key ${key} in the library. Find the right key with library_search.` });
const trashedItem = (key: string) => ({ error: `${key} is in the Zotero trash; it cannot be read.` });
export const outsideScope = (key: string, scope: Scope) => ({
  error: `${key} is outside this chat's scope (${scope.description}). To read it, ask the user with request_access.`,
});

/** The chat (thread) a tool runs in, from the run's config. */
export function threadIdOf(runtime: unknown): string | null {
  const r = runtime as { configurable?: { thread_id?: string }; config?: { configurable?: { thread_id?: string } } } | null;
  return r?.configurable?.thread_id ?? r?.config?.configurable?.thread_id ?? null;
}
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
  /** Papers the user allowed beyond a chat's scope (request_access); kept per chat. */
  approvals?: ScopeApprovals;
}

/** The words of a library_search, matched against an item's catalogue fields (a paper chat's own search). */
function matchesText(item: ItemData, text: string | null | undefined): boolean {
  const words = (text ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const creators = ((item.creators as { lastName?: string; firstName?: string; name?: string }[] | undefined) ?? [])
    .map((c) => [c.lastName, c.firstName, c.name].filter(Boolean).join(" "));
  const tags = ((item.tags as { tag: string }[] | undefined) ?? []).map((t) => t.tag);
  const fields = ["title", "date", "DOI", "publicationTitle", "bookTitle", "abstractNote"].map((f) => str(item, f) ?? "");
  const haystack = [...fields, ...creators, ...tags].join(" ").toLowerCase();
  return words.every((w) => haystack.includes(w));
}

export function makeTools({ library, store, files, approvals = memoryApprovals() }: ToolDeps) {
  const guard = new ScopeGuard(library);
  /** Papers the user allowed in this run's chat. */
  const allowedOf = async (runtime: unknown) => {
    const threadId = threadIdOf(runtime);
    return threadId ? approvals.approved(threadId) : [];
  };
  /** The error to return instead of reading an item, or null when this chat may read it. */
  async function refusal(runtime: unknown, key: string): Promise<Record<string, unknown> | null> {
    const scope = scopeOf(runtime as never);
    const access = await guard.check(scope, await allowedOf(runtime), key);
    if (access.ok) return null;
    return access.reason === "unknown" ? unknownItem(key) : access.reason === "trashed" ? trashedItem(key) : outsideScope(key, scope);
  }

  const listCollections = tool(
    async (_input, runtime) => {
      const scope = scopeOf(runtime);
      const all = await library.collections();
      if (scopeKind(scope) === "library") return { collections: all };
      if (scopeKind(scope) === "collection") return { collections: all.filter((c) => c.key === scope.collection_key) };
      return { collections: [], note: "This chat is about particular papers; the library's collections are outside its scope." };
    },
    {
      name: "list_collections",
      description: "List the Zotero collections in this chat's scope: key, name, parent collection key and item count.",
      schema: z.object({}),
    },
  );

  const librarySearch = tool(
    async ({ text, collection_key, limit }, runtime) => {
      const chat = scopeOf(runtime);
      const kind = scopeKind(chat);
      const n = Math.max(1, Math.min(limit, 50));
      if (kind !== "library" && collection_key && collection_key !== chat.collection_key) {
        return { error: `The collection ${collection_key} is outside this chat's scope (${chat.description}).` };
      }
      let items: ItemData[];
      if (kind === "items") {
        // The papers in scope and those allowed: Zotero's search does not take a list of keys.
        items = [];
        for (const key of [...chat.item_keys, ...(await allowedOf(runtime))]) {
          const access = await guard.check(chat, await allowedOf(runtime), key);
          if (access.ok && !items.some((i) => i.key === access.top.key) && matchesText(access.top, text)) items.push(access.top);
        }
        items = items.slice(0, n);
      } else {
        items = await library.topItems({ collectionKey: kind === "collection" ? chat.collection_key : (collection_key ?? null), text, limit: n });
      }
      const scope = kind === "library" ? collection_key || null : chat.description;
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
        "Find items by title, creator, year, tags or full text (Zotero's own search), within this chat's scope: its " +
        "papers, its collection, or the whole library (where collection_key narrows it to one collection).\n\n" +
        'Use it for catalogue questions ("which papers by X", "what is in this collection") and to find item keys. It ' +
        "matches words in titles, authors, tags and text; it cannot tell which papers are about a topic, so use " +
        "library_survey for that. Papers outside the scope can only be read after request_access.",
      schema: z.object({
        text: z.string().nullable().optional(),
        collection_key: z.string().nullable().optional(),
        limit: z.number().int().default(20),
      }),
    },
  );

  const libraryRead = tool(
    async ({ item_key, sections }, runtime) => {
      const wanted = new Set(sections?.length ? sections : ["metadata", "notes", "annotations", "attachments"]);
      const refused = await refusal(runtime, item_key);
      if (refused) return refused;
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
      description: "Read one item in this chat's scope: its metadata and abstract, child notes, PDF annotations and attachments.",
      schema: z.object({
        item_key: z.string(),
        sections: z.array(z.enum(["metadata", "notes", "annotations", "attachments"])).nullable().optional(),
      }),
    },
  );

  const NONE_KNOWN = "None of these item keys can be searched here. Find the right keys with library_search.";
  const OUTSIDE = "Some keys are outside this chat's scope (outside_scope); to search them, ask the user with request_access.";
  const NONE_INDEXED = "No paper in scope is indexed yet; ask the user to press Index for these papers.";

  /** Indexed sources Zotero no longer shows: PDFs (or their papers) in the trash, or deleted. */
  async function hiddenSources(revisions: Map<string, string>): Promise<Set<string>> {
    const hidden = new Set<string>();
    for (const sourceId of revisions.keys()) {
      if (!(await guard.check(LIBRARY, [], sourceId.replace(/^zotero:/, ""))).ok) hidden.add(sourceId);
    }
    return hidden;
  }

  /**
   * What a search in this run's chat covers: the given items, else the scope's papers or collection
   * (with the papers allowed in this chat), or the whole library (sources null). A key the model
   * passes that is unknown, in the trash or outside the scope is left out and reported.
   */
  async function indexedScope(itemKeys: string[] | null | undefined, runtime: unknown) {
    const scope = scopeOf(runtime as never);
    const allowed = await allowedOf(runtime);
    const kind = scopeKind(scope);
    const unknown: string[] = [];
    const outside: string[] = [];
    let targets: PdfTarget[] | null;
    if (itemKeys?.length) {
      const ok: string[] = [];
      for (const key of itemKeys) {
        const access = await guard.check(scope, allowed, key);
        if (access.ok) ok.push(key);
        else (access.reason === "outside" ? outside : unknown).push(key);
      }
      targets = ok.length ? await selectTargets(library, null, ok) : [];
    } else if (kind === "library") {
      targets = null;
    } else {
      targets = kind === "items" ? await selectTargets(library, null, scope.item_keys) : await selectTargets(library, scope.collection_key);
      if (allowed.length) targets.push(...(await selectTargets(library, null, allowed)));
      targets = targets.filter((t, i, all) => !t.item.deleted && all.findIndex((u) => u.attachmentKey === t.attachmentKey) === i);
    }
    if (!targets?.length && (unknown.length || outside.length)) return { kind: "refused" as const, unknown, outside };
    const revisions = await storedRevisions(store);
    if (targets === null) {
      const hidden = await hiddenSources(revisions);
      const sources = hidden.size ? [...revisions.keys()].filter((s) => !hidden.has(s)) : null;
      return { kind: "ok" as const, sources, notIndexed: [] as string[], unknown, outside };
    }
    const sources = targets.filter((t) => revisions.has(targetSourceId(t))).map(targetSourceId);
    const notIndexed = targets.filter((t) => !revisions.has(targetSourceId(t))).map((t) => `${label(t.item)}: ${titleOf(t.item) ?? ""}`);
    if (!sources.length) return { kind: "none" as const, notIndexed };
    return { kind: "ok" as const, sources, notIndexed, unknown, outside };
  }

  /** The tool answer for a refused or empty scope, or null to go on searching. */
  function emptyAnswer(found: Awaited<ReturnType<typeof indexedScope>>, key: "passages" | "papers") {
    if (found.kind === "refused") {
      return { [key]: [], unknown_keys: found.unknown, outside_scope: found.outside, note: found.outside.length ? OUTSIDE : NONE_KNOWN };
    }
    if (found.kind === "none") return { [key]: [], not_indexed: found.notIndexed.slice(0, 20), note: NONE_INDEXED };
    return null;
  }

  /** A search hit as the agent sees it, with its ready-made cite link. */
  function passageOf(result: SearchResult, hit: SearchHit) {
    const source = source_of(result, hit);
    const extra = (hit.extra ?? {}) as { pages?: number[]; year?: number | null; heading_path?: string[] };
    const pages = extra.pages ?? [];
    return {
      cite: cite(label_from(source.authors, extra.year ?? null), hit.source_id.replace(/^zotero:/, ""), pages[0] ?? null, hit.chunk_index, hit.source_revision),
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
      const found = await indexedScope(item_keys, runtime);
      const empty = emptyAnswer(found, "passages");
      if (empty || found.kind !== "ok") return empty;
      const result = await store.search(query, { sources: found.sources, categories: ["paper", "book"], rerank: true, n: Math.max(1, Math.min(top_n, 15)) }, runtime?.signal);
      return {
        scope: item_keys?.length ? "the given items" : scope.description,
        passages: result.hits.map((hit) => passageOf(result, hit)),
        not_indexed: found.notIndexed.slice(0, 20),
        unknown_keys: found.unknown,
        outside_scope: found.outside,
        ...(found.outside.length ? { note: OUTSIDE } : {}),
        rerank_error: result.rerank_error,
      };
    },
    {
      name: "library_retrieve",
      description:
        "Search the text of the indexed PDFs for passages that answer a question.\n\n" +
        "Searches the conversation's scope (its paper, its collection or the whole library), or only item_keys when " +
        "given (they must be in scope). Each passage carries a `cite` link: copy it exactly after any sentence it " +
        "supports. Also lists papers in scope that are not indexed yet.",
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
      const found = await indexedScope(item_keys, runtime);
      const empty = emptyAnswer(found, "papers");
      if (empty || found.kind !== "ok") return empty;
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
        outside_scope: found.outside,
        rerank_error: rerankError,
        note: found.outside.length ? OUTSIDE : "Read the papers you need with library_retrieve (pass their item_keys) or paper_read.",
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
    async ({ item_key, mode, pages }, runtime) => {
      const refused = await refusal(runtime, item_key);
      if (refused) return refused;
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
        "Read an indexed paper in this chat's scope: its outline (headings with pages), or the text of chosen pages.\n\n" +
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
