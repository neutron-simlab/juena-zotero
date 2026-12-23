// Chats and their runs (juena-core's chat routes, /stream, /resume and pending-interrupt, as
// juena-zotero runs them): one run per chat at a time; a chat cannot be deleted while it runs;
// each message carries the turn the panel set; a question the agent asks pauses the run until the
// user answers. After each run, the chat keeps only its latest checkpoint.

import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { HumanMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import {
  type ChatDetail, ChatNotFoundError, type Chats, DISPLAY_TEXT_KEY, EventMapper, RECURSION_LIMIT, type SqliteSaver, type WireEvent, describeToolCall,
} from "@juena-zotero/core";
import { AGENT_ID, type ZoteroAgent } from "../agent/factory.ts";
import { TOOL_LABELS } from "../agent/tools.ts";
import type { Work } from "../work.ts";
import { conflict, invalid, notFound } from "./errors.ts";
import { isUnnamed, suggestName } from "./names.ts";
import type { Threads } from "./threads.ts";
import type { UploadStore } from "./uploads.ts";

export interface StreamBody {
  message: string;
  thread_id: string;
  provider?: string;
  model?: string;
}

export interface ResumeBody {
  thread_id: string;
  interrupt_id: string;
  kind: string;
  answer: string;
  provider?: string;
  model?: string;
}

export const STALE_REPLY = "This reply is stale, already used, or does not belong to this thread";
export const BUSY = "This conversation is already running or being deleted";

/**
 * juena-core's invocation_error hook: what can be said safely about a failure the user can act on.
 * Anything else is "Internal server error" (and is logged).
 */
export function invocationError(error: unknown): string | null {
  const e = error as { status?: number; name?: string; message?: string; cause?: unknown };
  const status = e?.status ?? (e?.cause as { status?: number } | undefined)?.status;
  const message = String(e?.message ?? "");
  if (/API key not found|apiKey/i.test(message) && !status) return "No Blablador API key yet: add it in Zotero's Settings → JüNA.";
  if (status === 401 || status === 403) return "Blablador rejected the API key; check it in Zotero's Settings → JüNA.";
  if (status === 429) return "Blablador is busy (too many requests); try again in a minute.";
  if (status === 404 || (status ?? 0) >= 500 || e?.name === "TimeoutError") return "Blablador is not answering right now; try again in a few minutes.";
  if (/Connection error|NetworkError|Failed to fetch|ECONNREFUSED|ENOTFOUND/i.test(message) || e?.name === "APIConnectionError") {
    return "Blablador could not be reached; check the internet connection.";
  }
  return null;
}

export interface ChatServiceDeps {
  chats: Chats;
  saver: SqliteSaver;
  threads: Threads;
  uploads: UploadStore;
  work: Work;
  /** The agent, built from the current settings. */
  agent: () => ZoteroAgent;
  /** A Blablador key is saved (runs are refused before that). */
  hasKey: () => Promise<boolean>;
  /** The model of a message that names none (the Settings' default). */
  defaultModel?: () => string;
  /** The model that names chats. */
  nameModel?: () => BaseChatModel;
  logError?: (error: unknown) => void;
}

const config = (threadId: string) => ({ configurable: { thread_id: threadId } });
const pendingOf = (state: any) => (state?.tasks ?? []).flatMap((t: any) => t.interrupts ?? []) as { id: string; value: any }[];

export class ChatService {
  private readonly deps: ChatServiceDeps;
  /** Threads with a run or a deletion under way. */
  private readonly busy = new Set<string>();

  constructor(deps: ChatServiceDeps) {
    this.deps = deps;
  }

  isRunning(threadId: string): boolean {
    return this.busy.has(threadId);
  }

  private wrap<T>(promise: Promise<T>): Promise<T> {
    return promise.catch((error) => {
      if (error instanceof ChatNotFoundError) throw notFound("Chat not found");
      if (error instanceof RangeError) throw invalid(error.message);
      throw error;
    });
  }

  listChats(limit = 50) {
    return this.deps.chats.list({ agentId: AGENT_ID, limit });
  }

  /** One chat with its messages; images it shows are loaded so the panel can draw them at once. */
  async getChat(threadId: string) {
    const chat = (await this.wrap(this.deps.chats.get(threadId))) as { messages: { custom_data?: { attachments?: { upload_id?: string }[] } }[] };
    const ids = chat.messages.flatMap((m) => m.custom_data?.attachments ?? []).map((a) => a.upload_id).filter((id): id is string => Boolean(id));
    await this.deps.uploads.preload(ids);
    return chat;
  }

  createChat(threadId: string, title: string) {
    return this.wrap(this.deps.chats.create(threadId, AGENT_ID, title));
  }

  renameChat(threadId: string, title: string) {
    return this.wrap(this.deps.chats.update(threadId, { title }));
  }

  /** Name a chat that has no name yet. Never rejects for a model's failure: the next answer asks again. */
  async nameChat(threadId: string): Promise<{ named: boolean }> {
    const chat = (await this.wrap(this.deps.chats.get(threadId))) as ChatDetail;
    const { nameModel } = this.deps;
    if (!nameModel || !isUnnamed(chat) || !(await this.deps.hasKey())) return { named: false };
    try {
      const name = await this.deps.work.start(`name ${threadId}`, (closing) =>
        suggestName(nameModel(), chat.messages, AbortSignal.any([closing, AbortSignal.timeout(20_000)])),
      );
      return { named: name !== null && (await this.deps.chats.retitle(threadId, chat.title, name)) };
    } catch (error) {
      if (!invocationError(error)) this.deps.logError?.(error);
      return { named: false };
    }
  }

  /** The images a chat's messages show. */
  private async chatUploads(threadId: string): Promise<string[]> {
    const chat = (await this.wrap(this.deps.chats.get(threadId))) as { messages: { custom_data?: { attachments?: { upload_id?: string }[] } }[] };
    return chat.messages.flatMap((m) => m.custom_data?.attachments ?? []).map((a) => a.upload_id).filter((id): id is string => Boolean(id));
  }

  /** Delete a chat, and the images it sent that no other chat uses. */
  async deleteChat(threadId: string): Promise<void> {
    if (this.busy.has(threadId)) throw conflict("Thread has an active operation");
    this.busy.add(threadId);
    try {
      // The images its saved messages show, and any sent with a message that failed before it was saved.
      const images = [...new Set([...(await this.chatUploads(threadId)), ...(await this.deps.threads.uploadsOf(threadId))])];
      await this.wrap(this.deps.chats.delete(threadId));
      const inUse = await this.deps.threads.uploadsInUse(images);
      await this.deps.uploads.remove(images.filter((id) => !inUse.has(id)));
    } finally {
      this.busy.delete(threadId);
    }
  }

  /** Remove an image taken off the message box before it was sent; one a chat has sent stays. */
  async discardUpload(uploadId: string): Promise<void> {
    if (typeof uploadId !== "string") throw invalid("an upload id is required");
    if ((await this.deps.threads.uploadsInUse([uploadId])).has(uploadId)) return;
    await this.deps.uploads.remove([uploadId]);
  }

  /** A question the agent is still waiting on in this chat (e.g. after reopening it), or null. */
  async pendingInterrupt(threadId: string): Promise<WireEvent | null> {
    await this.wrap(this.deps.chats.get(threadId, { messages: false }));
    const [item] = pendingOf(await this.deps.agent().getState(config(threadId))).filter((i) => i.value?.kind === "clarification" && typeof i.value?.question === "string");
    if (!item) return null;
    return { type: "clarification_required", interrupt_id: item.id, asked_by: item.value.asked_by, question: item.value.question, options: item.value.options ?? [] };
  }

  /** A new message; events go to `onEvent` as they come. Rejects with an AbortError when stopped. */
  async stream(body: StreamBody, onEvent: (event: WireEvent) => void, signal: AbortSignal): Promise<void> {
    if (typeof body?.message !== "string" || typeof body?.thread_id !== "string") throw invalid("message and thread_id are required");
    if (body.thread_id.length > 255) throw invalid("thread_id is longer than 255 characters");
    this.reserve(body.thread_id);
    try {
      await this.wrap(this.deps.chats.beginTurn(body.thread_id, AGENT_ID));
      const context = this.deps.threads.contextFor(body.thread_id, body.model || this.deps.defaultModel?.(), { images: true });
      await this.deps.threads.recordUploads(body.thread_id, context.image_ids ?? []);
      await this.deps.threads.keepRun(body.thread_id, context);
      const message = new HumanMessage({ content: body.message, additional_kwargs: { [DISPLAY_TEXT_KEY]: body.message } });
      await this.run(body.thread_id, { messages: [message] }, context, onEvent, signal, [], "Internal server error");
    } finally {
      this.busy.delete(body.thread_id);
    }
  }

  /** The user's answer to the pending question; the same run continues, streamed like a message. */
  async resume(body: ResumeBody, onEvent: (event: WireEvent) => void, signal: AbortSignal): Promise<void> {
    this.reserve(body.thread_id);
    try {
      await this.wrap(this.deps.chats.get(body.thread_id, { messages: false }));
      const refuse = (content: string) => onEvent({ type: "error", content });
      onEvent({ type: "thread", thread_id: body.thread_id });
      if (body.kind !== "clarification") return refuse(`No interrupt kind is registered for ${JSON.stringify(body.kind)}`);
      const pending = pendingOf(await this.deps.agent().getState(config(body.thread_id)));
      const item = pending.find((i) => i.id === body.interrupt_id);
      if (!item) return refuse(STALE_REPLY);
      if (item.value?.kind !== "clarification") return refuse("This interrupt is not a pending clarification");
      const answer = String(body.answer ?? "").trim();
      if (!answer) return refuse("An answer must not be empty");
      // The paused message's own model, level, web and scope, whatever the composer shows now. (Only
      // a run from before 0.1.3 has none kept: it takes the options sent with the answer.)
      const context =
        (await this.deps.threads.keptRun(body.thread_id)) ??
        this.deps.threads.contextFor(body.thread_id, body.model || this.deps.defaultModel?.(), { images: false });
      await this.run(body.thread_id, new Command({ resume: { [body.interrupt_id]: answer } }), context, onEvent, signal, [body.interrupt_id], "Unable to resume this turn", false);
    } finally {
      this.busy.delete(body.thread_id);
    }
  }

  private reserve(threadId: string): void {
    if (this.busy.has(threadId)) throw conflict(BUSY);
    this.busy.add(threadId);
  }

  private async run(threadId: string, input: unknown, context: object, onEvent: (e: WireEvent) => void, signal: AbortSignal, answered: string[], fallback: string, sendThread = true): Promise<void> {
    const mapper = new EventMapper((name, args) => describeToolCall(name, args, TOOL_LABELS), answered);
    const emit = (events: WireEvent[]) => events.forEach((e) => onEvent(e));
    emit(sendThread ? mapper.start(threadId) : mapper.start(threadId).slice(1));
    if (!(await this.deps.hasKey())) {
      emit([{ type: "error", content: "No Blablador API key yet: add it in Zotero's Settings → JüNA." }, ...mapper.finish()]);
      return;
    }
    try {
      await this.deps.work.start(`answer ${threadId}`, async (closing) => {
        const stopped = AbortSignal.any([closing, signal]);
        try {
          const stream = await this.deps.agent().stream(input, { ...config(threadId), context, streamMode: ["messages", "updates"], signal: stopped, recursionLimit: RECURSION_LIMIT });
          for await (const [mode, chunk] of stream) emit(mapper.map(mode, chunk));
          emit(mapper.finish());
        } catch (error) {
          if (stopped.aborted) throw error;
          const safe = invocationError(error);
          if (!safe) this.deps.logError?.(error);
          emit([{ type: "error", content: safe ?? fallback }, ...mapper.finish()]);
        }
      });
    } finally {
      // The chat keeps its latest checkpoint only (a pending question and its state stay).
      await this.deps.saver.prune(threadId).catch((error) => this.deps.logError?.(error));
    }
  }
}
