// Test stand-ins for the agent: two papers (the first indexed), a store that records searches, and
// scripted chat models (the Python tests' RecordingModel, Searcher and Researcher).

import { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { AIMessage, type BaseMessage, SystemMessage } from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import type { SqliteStore } from "@juena-zotero/rag";
import type { DocumentFiles } from "../indexing/documents.ts";
import { ItemNotFoundError, type Library, type PdfTarget } from "../library/library.ts";
import type { ItemData } from "../library/metadata.ts";

export const INDEXED: ItemData = { key: "ITEM0001", itemType: "journalArticle", title: "Indexed paper", date: "2020", creators: [{ lastName: "Smith", firstName: "Jane" }], collections: ["COLL0001"] };
export const NOT_INDEXED: ItemData = { key: "ITEM0002", itemType: "journalArticle", title: "Waiting paper", date: "2021", creators: [{ lastName: "Jones", firstName: "Ann" }], collections: ["COLL0001"] };
/** A paper in Zotero's trash: no tool may read it. */
export const TRASHED: ItemData = { key: "TRASH001", itemType: "journalArticle", title: "Trashed paper", date: "2019", creators: [{ lastName: "Lee", firstName: "Kim" }], collections: [], deleted: true };

export class FakeLibrary implements Library {
  async collections() {
    return [{ key: "COLL0001", name: "NLP", parent_key: null, num_items: 2 }];
  }
  async topItems() {
    return [INDEXED, NOT_INDEXED];
  }
  async item(key: string): Promise<ItemData> {
    // A PDF's own key gives the attachment, as Zotero does.
    if (key === "ATT00001" || key === "ATT00002") return { key, itemType: "attachment", contentType: "application/pdf", parentItem: key === "ATT00001" ? "ITEM0001" : "ITEM0002" };
    const item = { ITEM0001: INDEXED, ITEM0002: NOT_INDEXED, TRASH001: TRASHED }[key];
    if (!item) throw new ItemNotFoundError(key);
    return item;
  }
  async children(key: string): Promise<ItemData[]> {
    if (key === "ITEM0001") return [{ key: "NOTE0001", itemType: "note", note: "<p>My <b>note</b></p>" }, { key: "ATT00001", itemType: "attachment", contentType: "application/pdf", title: "PDF" }];
    if (key === "ATT00001") return [{ key: "ANN00001", itemType: "annotation", annotationType: "highlight", annotationText: "key sentence", annotationComment: "", annotationPageLabel: "4", annotationColor: "#ffd400" }];
    return [];
  }
  async pdfTargets(items: ItemData[]): Promise<PdfTarget[]> {
    const targets: PdfTarget[] = [
      { item: INDEXED, attachmentKey: "ATT00001", attachmentId: 1, onDisk: true },
      { item: NOT_INDEXED, attachmentKey: "ATT00002", attachmentId: 2, onDisk: false },
    ];
    return items.flatMap((item) =>
      item.itemType === "attachment" ? [{ item, attachmentKey: item.key, attachmentId: 9, onDisk: true }] : targets.filter((t) => t.item.key === item.key),
    );
  }
  async pageHeights(): Promise<number[]> {
    return [842, 842, 842, 842, 842];
  }
  async pageCount(): Promise<number | null> {
    return null;
  }
  async structuredText(): Promise<never> {
    throw new Error("not in this fake");
  }
}

const SOURCE = { source_id: "zotero:ATT00001", category: "paper", active_revision: "r1", title: "Indexed paper", authors: ["Smith, Jane"], artifact_uri: null, artifact_format: "markdown", artifact_hash: null, parser: null, chunk_count: 3, updated_at: "2026-01-01T00:00:00+00:00" };

export function fakeStore() {
  const calls: [string, Record<string, unknown>][] = [];
  const store = {
    calls,
    async list_sources() {
      return [SOURCE];
    },
    async get_structure(id: string) {
      return id === SOURCE.source_id ? SOURCE : null;
    },
    async search(query: string, options: Record<string, unknown>) {
      calls.push([query, options]);
      const hit = {
        source_id: "zotero:ATT00001", source_revision: "r1", chunk_index: 0, chunk_id: "c0", text: "Diffusion was measured at 300 K.",
        source_uri: "zotero://select/library/items/ITEM0001", category: "paper", chunk_kind: "text", content_hash: "h",
        extra: { pages: [4, 5], year: 2020, heading_path: ["Results", "Diffusion"] }, embedding_model: "m", schema_version: 1, distance: 0.1, rerank_score: null,
      };
      return { sources: [SOURCE], hits: [hit], reranked_by: null, rerank_error: null };
    },
  };
  return store as unknown as SqliteStore & { calls: typeof calls };
}

export const DOCUMENT = "<!-- page 1 -->\n\n# Introduction\n\nWe study diffusion.\n\n<!-- page 4 -->\n\n# Results\n\nDiffusion was measured at 300 K.\n";

export function fakeFiles(markdown: string | null = DOCUMENT): DocumentFiles {
  return { write: async () => "file:///x", keepOnly: async () => {}, read: async () => markdown };
}

/** A message's text, whether its content is a string or content blocks. */
export function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : "")).join("");
  return "";
}

/** A chat model that answers with `respond(messages, systemPrompt)` and keeps what it was sent. */
export class ScriptedModel extends BaseChatModel {
  seen: BaseMessage[][] = [];
  respond: (messages: BaseMessage[], system: string) => AIMessage;
  vision = true;
  constructor(respond: (messages: BaseMessage[], system: string) => AIMessage = () => new AIMessage("ok")) {
    super({});
    this.respond = respond;
  }
  _llmType() {
    return "scripted";
  }
  override bindTools(): this {
    return this;
  }
  async _generate(messages: BaseMessage[]): Promise<ChatResult> {
    this.seen.push(messages);
    const message = this.respond(messages, contentText(messages.find((m) => SystemMessage.isInstance(m))?.content));
    return { generations: [{ message, text: typeof message.content === "string" ? message.content : "" }] };
  }
}
