// Shapes of the server's JSON: juena-core's chat routes and the app's /zotero and /setup routes.

export interface Collection {
  key: string;
  name: string;
  parent_key: string | null;
  num_items: number;
}

export interface ItemRow {
  key: string;
  title: string;
  label: string;
  item_type: string;
  attachment_key: string | null;
  indexed: boolean;
}

export interface ItemsResponse {
  pdf_total: number;
  pdf_indexed: number;
  items: ItemRow[];
}

/** `GET /zotero/items/{key}`: one item and whether its PDFs are indexed. */
export interface ItemStatus {
  key: string;
  title: string | null;
  label: string;
  item_type: string;
  pdfs: { attachment_key: string; indexed: boolean; on_disk: boolean; pages: number | null; too_long: boolean }[];
  indexed: boolean;
  /** The server's page limit; longer PDFs are only indexed when forced. 0 = no limit. */
  max_pages: number;
}

export type IndexState = "idle" | "running" | "done" | "failed";

export interface IndexStatus {
  state: IndexState;
  /** What the job indexes: one collection, the whole library, or papers asked for one by one. */
  target?: "collection" | "library" | "items";
  collection_key: string | null;
  done: number;
  total: number;
  indexed?: number;
  unchanged?: number;
  current: string | null;
  errors: { title: string; error: string }[];
  /** PDFs left out for being longer than the page limit (not errors; they count in `done`). */
  skipped?: { item_key: string; title: string; pages: number }[];
  /** Item keys asked for with `item_keys`, including ones queued into a running job. */
  requested_items?: string[];
  /** When the current (or last) job started, ISO 8601; for elapsed time and an estimate. */
  started_at?: string | null;
}

/** `GET /zotero/index/state`: per item, indexed or skipped. Items not listed are not indexed. */
export type ItemIndexState = { state: "indexed" } | { state: "skipped"; pages: number };

export interface IndexStateResponse {
  items: Record<string, ItemIndexState>;
}

/** What to index: exactly one of these. `force` indexes the papers even past the page limit. */
export type IndexTarget = { collection_key: string } | { item_keys: string[]; force?: boolean } | { all: true };

/**
 * A chat's search scope. `item_keys` (papers) and `collection_key` are exclusive;
 * neither means the whole library. `page` is the page in view, only with `item_keys`.
 */
export interface ThreadScope {
  collection_key?: string | null;
  item_keys?: string[] | null;
  page?: number | null;
}

export interface ChatSummary {
  thread_id: string;
  agent_id: string;
  title: string;
  summary: string | null;
  created_at: string;
  updated_at: string;
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  id: string | null;
}

/** An image attached to a question, as the transcript records it. */
export interface MessageAttachment {
  name?: string;
  upload_id?: string;
  media_type?: string;
  size_bytes?: number;
}

export interface ChatMessage {
  type: "human" | "ai" | "tool" | "custom" | "system";
  id?: string | null;
  content: string;
  tool_calls?: ToolCall[];
  tool_call_id?: string | null;
  run_id?: string | null;
  custom_data?: {
    attachments?: MessageAttachment[];
    /** What this message asked the user, with the user's answers. */
    answered_questions?: { question: string; answer: string }[];
    [key: string]: unknown;
  };
  /** `unchecked`: the answer used no source (no paper, item, web page or attached image). */
  response_metadata?: { model_name?: string; unchecked?: boolean; [key: string]: unknown };
}

export interface ChatDetail extends ChatSummary {
  messages: ChatMessage[];
}

/** One decoded payload from `POST /stream`. Unknown types are kept, not dropped. */
export type StreamEvent =
  | { type: "thread"; thread_id: string }
  | { type: "token"; content: string }
  | { type: "message"; content: ChatMessage }
  | {
      type: "status";
      phase: string;
      label: string;
      tool?: string;
      tool_call_id?: string | null;
      failed?: boolean;
    }
  | { type: "error"; content: string }
  | ClarificationEvent
  | { type: "other"; raw: Record<string, unknown> };

/** The agent paused to ask the user (`ask_user`); answer it with `POST /resume`. */
export interface ClarificationEvent {
  type: "clarification_required";
  interrupt_id: string;
  asked_by: string;
  question: string;
  options: string[];
}

/** Body of `POST /resume`: the user's answer to a pending question. */
export interface ResumeRequest {
  thread_id: string;
  interrupt_id: string;
  kind: "clarification";
  answer: string;
  provider?: string;
  model?: string;
}

export interface StreamRequest {
  message: string;
  thread_id: string;
  /** Per-message model choice; juena-core falls back to its defaults without them. */
  provider?: string;
  model?: string;
}

// ---------------------------------------------------------------- chat options and turns

export type Level = "quick" | "balanced" | "deep";

export interface ModelInfo {
  id: string;
  label: string;
  /** Context window in tokens. */
  context: number;
  /** Whether the model accepts images. */
  vision: boolean;
  /** Whether the provider currently lists it. */
  available: boolean;
}

export interface LevelInfo {
  id: Level;
  label: string;
  hint: string;
  /** Tool calls per answer, or per research round when `rounds` > 1. */
  tool_budget?: number;
  rounds?: number;
}

/** `GET /zotero/options`: what the composer can offer. */
export interface ChatOptions {
  provider: string;
  default_model: string;
  models: ModelInfo[];
  levels: LevelInfo[];
  /** A web-search (Tavily) key is configured. */
  web_search: boolean;
}

/** Which history list a thread belongs to: one paper's chats, or the library chats. */
export type ThreadContext = { kind: "paper"; item_key: string } | { kind: "library" };

/** Body of `PUT /zotero/threads/{id}/turn`, sent before every message. */
export interface TurnBody extends ThreadScope {
  context: ThreadContext;
  level: Level;
  web: boolean;
  image_ids: string[];
}

/** `GET /zotero/threads`: one chat in a context's history. */
export interface ThreadRow {
  thread_id: string;
  title: string;
  updated_at: string;
  kind: "paper" | "library";
  item_key: string | null;
}

/** `GET /zotero/passages/{attachment_key}/{chunk}`: one cited passage and where it is on its page. */
export interface Passage {
  attachment_key: string;
  item_key: string | null;
  title: string | null;
  label: string | null;
  page: number | null;
  /** Boxes on `page` in PDF points, origin bottom-left: [x1, y1, x2, y2]. */
  rects: [number, number, number, number][];
  text: string;
  /** The passage's own text, without the heading lines the chunker adds: for a Zotero highlight. */
  quote: string;
  section: string | null;
  page_height: number | null;
  /** Zotero's annotation order key for a highlight on this passage. */
  sort_index: string | null;
}

export type RelatedKind = "references" | "citations" | "similar";

export interface RelatedWork {
  title: string;
  authors: string[];
  year: number | null;
  doi: string | null;
  url: string | null;
  cited_by_count: number | null;
  in_library: boolean;
  item_key: string | null;
}

/** `GET /zotero/items/{key}/related`: works around a paper, from OpenAlex. */
export interface RelatedResponse {
  source: { openalex_id: string; doi: string | null; title: string | null } | null;
  works: RelatedWork[];
}

export interface UploadResult {
  id: string;
  mime_type: string;
  bytes: number;
}

// ---------------------------------------------------------------- settings

export type SetupMode = "setup" | "ready";

/** Saved settings as the engine reports them. Keys are never returned, only whether one is saved. */
export interface SavedSettings {
  provider: string;
  model: string;
  api_key_set: boolean;
  /** PDFs with more pages are not indexed unless forced; 0 = no limit. */
  max_pages: number;
  /** A Tavily (web search) key is saved. */
  tavily_key_set: boolean;
}

export interface SetupStatus {
  /** "setup" until a Blablador key is saved. */
  mode: SetupMode;
  problems: string[];
  settings: SavedSettings;
}

/** The Settings form. Omitted or empty keys keep the saved ones. */
export interface SettingsPayload {
  model?: string;
  max_pages?: number;
  api_key?: string;
  tavily_api_key?: string;
}

export interface CheckResult {
  ok: boolean;
  message: string;
}

/** Getting a Blablador key through the user's approval in the browser. */
export type ConnectionState =
  /** Nothing is open; `ok` and `message` say how the last request ended. */
  | { step: "idle"; ok?: boolean; message?: string }
  /** The user compares the code and approves at the address. */
  | { step: "waiting"; user_code: string; approve_url: string };

/** The engine's state: starting with Zotero, failed to start, or running (and set up or not). */
export type EngineState = { kind: "starting" } | { kind: "failed"; message: string } | { kind: "status"; status: SetupStatus };
