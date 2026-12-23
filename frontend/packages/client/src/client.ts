// What the panel, the JüNA window and the settings pane ask of JüNA. Inside Zotero, the engine
// answers it (apps/zotero's engineClient); the shapes are those the Python server's routes had
// (juena-core's chat routes and the app's /zotero routes), so the UI did not change with the move.

import type {
  ChatDetail,
  ChatOptions,
  ChatSummary,
  CheckResult,
  ClarificationEvent,
  Collection,
  ConnectionState,
  EngineState,
  IndexStateResponse,
  IndexStatus,
  IndexTarget,
  ItemStatus,
  ItemsResponse,
  Passage,
  RelatedKind,
  RelatedResponse,
  ResumeRequest,
  SettingsPayload,
  StreamEvent,
  StreamRequest,
  ThreadContext,
  ThreadRow,
  ThreadScope,
  TurnBody,
  UploadResult,
} from "./types.ts";

export const AGENT_ID = "zotero";

/** Every method rejects with an ApiError (carrying the status the Python route answered) when refused. */
export interface Client {
  listChats(limit?: number): Promise<ChatSummary[]>;
  getChat(threadId: string): Promise<ChatDetail>;
  createChat(threadId: string, title: string): Promise<ChatSummary>;
  renameChat(threadId: string, title: string): Promise<ChatSummary>;
  /** Let a fast model name a chat that has no name yet; `named` is false while it has no topic. */
  nameChat(threadId: string): Promise<{ named: boolean }>;
  /** Delete a chat with its checkpoints and files (refused while it answers). */
  deleteChat(threadId: string): Promise<void>;
  /** Send a message; `onEvent` gets every event as it comes. Rejects with an AbortError when `signal` fires. */
  streamChat(body: StreamRequest, onEvent: (event: StreamEvent) => void, signal: AbortSignal): Promise<void>;
  /** Answer the agent's pending question; the same run continues, streamed like a message. */
  resumeChat(body: ResumeRequest, onEvent: (event: StreamEvent) => void, signal: AbortSignal): Promise<void>;
  /** A question the agent is still waiting on in this chat, or null (e.g. after reopening it). */
  getPendingInterrupt(threadId: string): Promise<ClarificationEvent | null>;

  listCollections(): Promise<Collection[]>;
  listItems(collectionKey: string): Promise<ItemsResponse>;
  /** Items whose metadata or text matches, for adding papers to a question. */
  searchItems(text: string, options?: { collection?: string | null; limit?: number }): Promise<ItemsResponse>;
  getItem(itemKey: string): Promise<ItemStatus>;
  /** Works a paper cites, works citing it, or similar works (read-only, from OpenAlex). */
  getRelated(itemKey: string, kind: RelatedKind, limit?: number): Promise<RelatedResponse>;
  /**
   * One cited passage: its page, the boxes to highlight, its text and section. With the citation's
   * revision, a paper re-indexed since then is refused (ApiError 409: the passage may have changed).
   */
  getPassage(attachmentKey: string, chunk: number, revision?: string | null): Promise<Passage>;
  setThreadScope(threadId: string, scope: ThreadScope): Promise<void>;
  /** What the next message is about and how to answer it; send before every message. */
  setTurn(threadId: string, turn: TurnBody): Promise<void>;
  /** One paper's chats, or the library chats, newest first. */
  listThreads(context: ThreadContext): Promise<ThreadRow[]>;
  getOptions(): Promise<ChatOptions>;
  uploadImage(image: Blob, filename: string): Promise<UploadResult>;
  /** Remove an uploaded image taken off the message box unsent (one a chat has sent stays). */
  discardUpload(id: string): Promise<void>;
  /** Where an uploaded image can be shown from (a data URL; "" until its chat has been loaded). */
  uploadUrl(id: string): string;
  /** Start indexing: "started", or "busy" when a job runs (papers asked for by key join it instead). */
  startIndex(target: IndexTarget): Promise<"started" | "busy">;
  getIndexStatus(): Promise<IndexStatus>;
  getIndexState(): Promise<IndexStateResponse>;

  /** Whether the engine runs, and whether it is set up. */
  getEngineState(): Promise<EngineState>;
  saveSettings(payload: SettingsPayload): Promise<void>;
  /** Try the form's key, endpoint and model; nothing is saved. */
  testSettings(payload: SettingsPayload): Promise<CheckResult>;
  /** Ask Blablador for a key; the engine waits for the approval and saves the key. */
  connectBlablador(): Promise<ConnectionState>;
  getConnection(): Promise<ConnectionState>;
  cancelConnection(): Promise<void>;
}
