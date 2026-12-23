// The engine's API for the windows (apps/zotero's engineClient): the panel's Client methods, by name.
// Only JSON strings cross between windows, so nothing from a window is kept here, and a result or
// an error is one envelope: {"ok": value} or {"error": {status, name, message}}. Streams send each
// event as JSON, and a window stops its runs by id (Gecko keeps a closed window's functions callable,
// so the engine cannot tell that a window went away).

import { IndexJobRunning } from "./indexing/job.ts";
import { ServiceError, invalid } from "./services/errors.ts";
import type { EngineServices } from "./services/index.ts";
import { ITEM_KEY } from "./library/metadata.ts";

export interface EngineApi {
  call(method: string, argsJson: string): Promise<string>;
  stream(kind: "stream" | "resume", bodyJson: string, runId: string, onEvent: (json: string) => void): Promise<string>;
  cancel(runId: string): void;
  /** An uploaded image as a data URL ("" until loaded). */
  uploadUrl(id: string): string;
}

type Handler = (s: EngineServices, ...args: any[]) => Promise<unknown>;

const isKey = (k: unknown) => typeof k === "string" && ITEM_KEY.test(k);

/** The Python route's IndexIn: exactly one target; force only with item keys. */
function indexRequest(target: { collection_key?: string; item_keys?: string[]; all?: boolean; force?: boolean }) {
  const items = target.item_keys ?? [];
  if ([Boolean(target.collection_key), items.length > 0, target.all === true].filter(Boolean).length !== 1) {
    throw invalid("give exactly one of collection_key, item_keys or all=true");
  }
  if (target.force && !items.length) throw invalid("force works only with item_keys");
  if ((target.collection_key && !isKey(target.collection_key)) || !items.every(isKey)) throw invalid("not a Zotero key");
  return { collection_key: target.collection_key ?? null, item_keys: items, force: Boolean(target.force) };
}

const HANDLERS: Record<string, Handler> = {
  listChats: (s, limit = 50) => s.chat.listChats(limit),
  getChat: (s, threadId) => s.chat.getChat(threadId),
  createChat: (s, threadId, title) => s.chat.createChat(threadId, title),
  renameChat: (s, threadId, title) => s.chat.renameChat(threadId, title),
  nameChat: (s, threadId) => s.chat.nameChat(threadId),
  deleteChat: (s, threadId) => s.chat.deleteChat(threadId),
  getPendingInterrupt: (s, threadId) => s.chat.pendingInterrupt(threadId),
  listCollections: (s) => s.browse.collections(),
  listItems: (s, collection) => s.browse.items({ collection }),
  searchItems: (s, text, options = {}) => s.browse.items({ q: text, collection: options.collection ?? null, limit: options.limit ?? 20 }),
  getItem: (s, itemKey) => s.browse.item(itemKey),
  getRelated: (s, itemKey, kind = "references", limit = 20) => s.related.related(itemKey, kind, limit),
  getPassage: (s, attachmentKey, chunk, revision = null) => s.passages.passage(attachmentKey, chunk, revision),
  setThreadScope: (s, threadId, scope) => s.threads.setScope(threadId, scope),
  setTurn: (s, threadId, turn) => s.threads.setTurn(threadId, turn),
  listThreads: (s, context) => s.threads.list(context),
  getOptions: (s) => s.options.options(),
  uploadImage: (s, base64, mediaType) => s.uploads.save(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)), mediaType),
  discardUpload: (s, id) => s.chat.discardUpload(id),
  startIndex: async (s, target) => {
    try {
      await s.index.start(indexRequest(target));
      return "started";
    } catch (error) {
      if (error instanceof IndexJobRunning) return "busy";
      throw error;
    }
  },
  getIndexStatus: async (s) => s.index.status(),
  getIndexState: async (s) => ({ items: await s.index.items() }),
  getStatus: (s) => s.settings.status(),
  saveSettings: (s, payload) => s.settings.save(payload),
  testSettings: (s, payload) => s.testModel(payload),
  connectBlablador: (s) => s.connection.start(),
  getConnection: async (s) => s.connection.state,
  cancelConnection: async (s) => s.connection.cancel(),
};

function envelope(error: unknown): string {
  const e = error as { name?: string; message?: string };
  const status = error instanceof ServiceError ? error.status : error instanceof RangeError ? 422 : 500;
  return JSON.stringify({ error: { status, name: e?.name ?? "Error", message: String(e?.message ?? error) } });
}

export function engineApi(services: () => Promise<EngineServices>, loaded: () => EngineServices | null, logError: (e: unknown) => void): EngineApi {
  const runs = new Map<string, AbortController>();
  return {
    async call(method, argsJson) {
      const handler = HANDLERS[method];
      if (!handler) return envelope(new ServiceError(404, `No engine method ${method}`));
      try {
        const result = await handler(await services(), ...(JSON.parse(argsJson) as unknown[]));
        return JSON.stringify({ ok: result ?? null });
      } catch (error) {
        if (!(error instanceof ServiceError) && !(error instanceof RangeError)) logError(error);
        return envelope(error);
      }
    },
    async stream(kind, bodyJson, runId, onEvent) {
      const controller = new AbortController();
      runs.set(runId, controller);
      try {
        const s = await services();
        const body = JSON.parse(bodyJson);
        const send = (event: unknown) => {
          try {
            onEvent(JSON.stringify(event));
          } catch {
            // The window that asked is gone.
            controller.abort();
          }
        };
        await (kind === "stream" ? s.chat.stream(body, send, controller.signal) : s.chat.resume(body, send, controller.signal));
        return JSON.stringify({ ok: null });
      } catch (error) {
        if (controller.signal.aborted) return JSON.stringify({ error: { status: 499, name: "AbortError", message: "The answer was stopped." } });
        if (!(error instanceof ServiceError)) logError(error);
        return envelope(error);
      } finally {
        runs.delete(runId);
      }
    },
    cancel(runId) {
      runs.get(runId)?.abort();
    },
    uploadUrl(id) {
      return loaded()?.uploads.url(id) ?? "";
    },
  };
}
