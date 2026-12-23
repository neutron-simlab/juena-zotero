// The Client of every JüNA view in this window, answered by the engine (Zotero.JuenaZotero.engine:
// one per Zotero process, in a hidden window, started by bootstrap.js).
//
// Across windows only JSON strings travel, so no object from this window is kept by the engine,
// and errors are re-created here: a refusal as an ApiError with the status the Python server's
// route answered, a Stop as an AbortError. Gecko keeps a closed window's functions callable, so the
// engine cannot notice that a window went away: on `unload`, this window cancels its runs itself.

import { ApiError, type Client, type EngineState, type StreamEvent, decodeStreamEvent } from "@juena-zotero/client";

declare const Zotero: any;

interface EngineApi {
  call(method: string, argsJson: string): Promise<string>;
  stream(kind: "stream" | "resume", bodyJson: string, runId: string, onEvent: (json: string) => void): Promise<string>;
  cancel(runId: string): void;
  uploadUrl(id: string): string;
}

const ENGINE_WAIT_MS = 60_000;

/** The engine's API, waiting while it starts with Zotero. */
async function api(): Promise<EngineApi> {
  const started = Date.now();
  for (;;) {
    const jz = Zotero.JuenaZotero;
    if (jz?.engine) return jz.engine.api();
    if (jz?.engineError) throw new ApiError(503, `JüNA's engine did not start: ${jz.engineError}`);
    if (Date.now() - started > ENGINE_WAIT_MS) throw new ApiError(503, "JüNA's engine is not running; restart Zotero.");
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function unwrap<T>(json: string): T {
  const result = JSON.parse(json) as { ok?: T; error?: { status: number; name: string; message: string } };
  if (result.error) {
    if (result.error.name === "AbortError") throw new DOMException(result.error.message, "AbortError");
    throw new ApiError(result.error.status, result.error.message);
  }
  return result.ok as T;
}

async function call<T>(method: string, ...args: unknown[]): Promise<T> {
  return unwrap<T>(await (await api()).call(method, JSON.stringify(args)));
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** The engine's state without waiting: starting, failed, or running (set up or not). */
export async function engineState(): Promise<EngineState> {
  const jz = Zotero.JuenaZotero;
  if (jz?.engineError) return { kind: "failed", message: String(jz.engineError) };
  if (!jz?.engine) return { kind: "starting" };
  try {
    return { kind: "status", status: await call("getStatus") };
  } catch (error) {
    return { kind: "failed", message: String((error as Error)?.message ?? error) };
  }
}

/** A Client for the views of `win`. */
export function engineClient(win: Window): Client {
  const runs = new Set<string>();
  win.addEventListener(
    "unload",
    () => {
      const engine = Zotero.JuenaZotero?.engine;
      if (engine) for (const id of runs) engine.api().cancel(id);
    },
    { once: true },
  );

  const run = async (kind: "stream" | "resume", body: unknown, onEvent: (event: StreamEvent) => void, signal: AbortSignal) => {
    const engine = await api();
    if (signal.aborted) throw new DOMException("The answer was stopped.", "AbortError");
    const runId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    runs.add(runId);
    const stop = () => engine.cancel(runId);
    signal.addEventListener("abort", stop);
    try {
      const result = await engine.stream(kind, JSON.stringify(body), runId, (json) => {
        const event = decodeStreamEvent(json);
        if (event) onEvent(event);
      });
      unwrap<null>(result);
      if (signal.aborted) throw new DOMException("The answer was stopped.", "AbortError");
    } finally {
      runs.delete(runId);
      signal.removeEventListener("abort", stop);
    }
  };

  return {
    listChats: (limit = 50) => call("listChats", limit),
    getChat: (threadId) => call("getChat", threadId),
    createChat: (threadId, title) => call("createChat", threadId, title),
    renameChat: (threadId, title) => call("renameChat", threadId, title),
    nameChat: (threadId) => call("nameChat", threadId),
    deleteChat: (threadId) => call("deleteChat", threadId),
    streamChat: (body, onEvent, signal) => run("stream", body, onEvent, signal),
    resumeChat: (body, onEvent, signal) => run("resume", body, onEvent, signal),
    getPendingInterrupt: async (threadId) => {
      const pending = await call<Record<string, unknown> | null>("getPendingInterrupt", threadId);
      const event = pending ? decodeStreamEvent(JSON.stringify(pending)) : null;
      return event?.type === "clarification_required" && event.interrupt_id ? event : null;
    },
    listCollections: () => call("listCollections"),
    listItems: (collectionKey) => call("listItems", collectionKey),
    searchItems: (text, options = {}) => call("searchItems", text, options),
    getItem: (itemKey) => call("getItem", itemKey),
    getRelated: (itemKey, kind, limit = 20) => call("getRelated", itemKey, kind, limit),
    getPassage: (attachmentKey, chunk, revision = null) => call("getPassage", attachmentKey, chunk, revision),
    setThreadScope: (threadId, scope) => call("setThreadScope", threadId, scope),
    setTurn: (threadId, turn) => call("setTurn", threadId, turn),
    listThreads: (context) => call("listThreads", context),
    getOptions: () => call("getOptions"),
    uploadImage: async (image) => call("uploadImage", base64(new Uint8Array(await image.arrayBuffer())), image.type),
    discardUpload: (id) => call("discardUpload", id),
    uploadUrl: (id) => {
      try {
        return Zotero.JuenaZotero?.engine?.api().uploadUrl(id) ?? "";
      } catch {
        return "";
      }
    },
    startIndex: (target) => call("startIndex", target),
    getIndexStatus: () => call("getIndexStatus"),
    getIndexState: () => call("getIndexState"),
    getEngineState: engineState,
    saveSettings: (payload) => call("saveSettings", payload),
    testSettings: (payload) => call("testSettings", payload),
    connectBlablador: () => call("connectBlablador"),
    getConnection: () => call("getConnection"),
    cancelConnection: () => call("cancelConnection"),
  };
}
