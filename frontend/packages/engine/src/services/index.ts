// Every service the panel uses, built once per engine on the engine's database and Zotero, and
// rebuilt where they depend on the settings (models, embedder, reranker, agent) when those change.

import { BLABLADOR_BASE_URL, Chats, type ModelSettings, SqliteSaver, blabladorFetch, buildChatModel, forgetChatModels } from "@juena-zotero/core";
import {
  BlabladorEmbedder, BlabladorReranker, DEFAULT_DIMENSION, DEFAULT_EMBEDDING_MODEL, type Embedder, type Reranker, SqliteStore,
} from "@juena-zotero/rag";
import type { Db } from "@juena-zotero/sqlite";
import { type ZoteroAgent, buildZoteroAgent } from "../agent/factory.ts";
import { geckoHistoryFiles } from "../agent/history.ts";
import type { HostEnv } from "../host.ts";
import { geckoDocumentFiles } from "../indexing/documents.ts";
import { Indexer } from "../indexing/indexer.ts";
import { IndexJob } from "../indexing/job.ts";
import { pruneDeleted } from "../indexing/prune.ts";
import { IndexService } from "../indexing/service.ts";
import { IndexState } from "../indexing/state.ts";
import { ZoteroLibrary } from "../library/zotero.ts";
import { zoteroChunker } from "../parsing/zoteroChunker.ts";
import type { Work } from "../work.ts";
import { Browse } from "./browse.ts";
import { ChatService } from "./chat.ts";
import { BlabladorConnection, deviceName } from "./connect.ts";
import { NAMING_MODEL } from "./names.ts";
import { Options } from "./options.ts";
import { Passages } from "./passages.ts";
import { Related } from "./related.ts";
import { type PrefStore, type SecretStore, Settings, type SettingsValues, checkModel, loginManagerSecrets, zoteroPrefs } from "./settings.ts";
import { Threads } from "./threads.ts";
import { UploadStore, geckoUploadFiles } from "./uploads.ts";

export interface EngineServices {
  settings: Settings;
  /** Try the form's key and endpoint (nothing is saved). */
  testModel(payload: Parameters<Settings["resolve"]>[0]): Promise<{ ok: boolean; message: string }>;
  /** Getting a Blablador key through the user's approval in the browser. */
  connection: BlabladorConnection;
  options: Options;
  browse: Browse;
  passages: Passages;
  related: Related;
  uploads: UploadStore;
  threads: Threads;
  chat: ChatService;
  index: IndexService;
  /** Stop listening to Zotero (the engine is closing). */
  dispose(): void;
}

/** Blablador's embedding model with the key and endpoint of the moment. */
function settingsEmbedder(current: () => SettingsValues, fetchImpl: typeof fetch): Embedder & { reset(): void } {
  let built: BlabladorEmbedder | null = null;
  const get = () => {
    const v = current();
    if (!v.api_key) throw new Error("No Blablador API key yet: add it in Zotero's Settings → JüNA.");
    built ??= new BlabladorEmbedder({ apiKey: v.api_key, baseURL: BLABLADOR_BASE_URL, fetch: fetchImpl });
    return built;
  };
  return {
    metadata: { model: DEFAULT_EMBEDDING_MODEL, dimension: DEFAULT_DIMENSION, max_input_tokens: 8192 },
    embed_documents: (texts, signal) => get().embed_documents(texts, signal),
    embed_query: (text, signal) => get().embed_query(text, signal),
    reset: () => void (built = null),
  };
}

function settingsReranker(current: () => SettingsValues, fetchImpl: typeof fetch): Reranker & { reset(): void } {
  let built: BlabladorReranker | null = null;
  const get = () => {
    const v = current();
    if (!v.api_key) throw new Error("No Blablador API key yet: add it in Zotero's Settings → JüNA.");
    built ??= new BlabladorReranker({ apiKey: v.api_key, baseURL: BLABLADOR_BASE_URL, fetch: fetchImpl });
    return built;
  };
  return {
    get name() {
      return get().name;
    },
    rerank: (query, candidates, n, signal) => get().rerank(query, candidates, n, signal),
    reset: () => void (built = null),
  };
}

/** Where the services keep things; the defaults are JüNA's own (dev probes use their own). */
export interface ServiceOptions {
  dataDir?: string;
  prefs?: PrefStore;
  secrets?: SecretStore;
}

export async function createServices(env: HostEnv, db: Db, work: Work, options: ServiceOptions = {}): Promise<EngineServices> {
  const fetchImpl = env.fetch ?? fetch;
  // Every request that carries the Blablador key goes to the official endpoint only.
  const blablador = blabladorFetch(fetchImpl);
  const dir = (name: string) => PathUtils.join(options.dataDir ?? env.dataDir, name);
  const settings = new Settings(options.prefs ?? zoteroPrefs(env.Zotero), options.secrets ?? loginManagerSecrets());
  let current = await settings.values();
  const modelSettings = (): ModelSettings => ({ apiKey: current.api_key ?? "", baseURL: BLABLADOR_BASE_URL, fetch: blablador });

  const library = new ZoteroLibrary(env.Zotero);
  const embedder = settingsEmbedder(() => current, blablador);
  const reranker = settingsReranker(() => current, blablador);
  const store = await SqliteStore.open(db, { embedder, reranker });
  const files = geckoDocumentFiles(dir("documents"));
  const history = geckoHistoryFiles(dir("conversations"));
  const uploads = new UploadStore(geckoUploadFiles(dir("uploads")));
  const saver = new SqliteSaver(db);
  let threads: Threads;
  const chats = new Chats(db, saver, async (threadId) => {
    await history.removeThread(threadId);
    await threads.forget(threadId);
  });
  threads = new Threads(db, library, chats);

  const state = new IndexState(db);

  // PDFs deleted for good leave the index with them: the ones Zotero reports as deleted at once,
  // and, once per start, any deleted while the plugin was off (a sweep with a safety limit).
  const prune = { library, store, files, state };
  const logPrune = (what: string, result: { removed: string[]; refused?: string }) => {
    if (result.removed.length) env.log(`${what}: removed ${result.removed.length} deleted PDF(s) from the index`);
    if (result.refused) env.log(`${what}: ${result.refused}`);
  };
  void work.start("prune", () => pruneDeleted(prune)).then((r) => logPrune("index sweep", r), (e) => env.Zotero?.logError?.(e));
  const observer = env.Zotero?.Notifier?.registerObserver?.(
    {
      notify(event: string, _type: string, _ids: unknown[], extraData: Record<string, { key?: string }> | undefined) {
        if (event !== "delete") return;
        const keys = Object.values(extraData ?? {}).map((d) => d?.key).filter((k): k is string => typeof k === "string");
        if (keys.length) void work.start("prune", () => pruneDeleted(prune, keys)).then((r) => logPrune("deleted in Zotero", r), (e) => env.Zotero?.logError?.(e));
      },
    },
    ["item"],
    "juena-zotero-index",
  );
  const job = new IndexJob(library, new Indexer({ library, store, files, chunker: zoteroChunker() }), { maxPages: current.max_pages, state });

  let agent: ZoteroAgent | null = null;
  const agentNow = () =>
    (agent ??= buildZoteroAgent({ library, store, files, uploads, saver, history, settings: modelSettings, tavilyKey: () => current.tavily_key, fetch: fetchImpl, approvals: threads }));

  settings.onChange(() => {
    void settings.values().then((v) => {
      current = v;
      job.maxPages = v.max_pages;
      forgetChatModels();
      embedder.reset();
      reranker.reset();
      agent = null;
    });
  });

  const connection = new BlabladorConnection({ fetch: fetchImpl, save: (key) => settings.save({ api_key: key }), device: deviceName() });

  return {
    settings,
    testModel: async (payload) => checkModel(await settings.resolve(payload), fetchImpl),
    connection,
    options: new Options(settings, blablador),
    browse: new Browse(library, store, async () => current.max_pages),
    passages: new Passages(library, store),
    related: new Related(library, fetchImpl),
    uploads,
    threads,
    chat: new ChatService({
      chats, saver, threads, uploads, work, agent: agentNow,
      hasKey: async () => Boolean(current.api_key),
      defaultModel: () => current.model,
      nameModel: () => buildChatModel(modelSettings(), NAMING_MODEL, "quick", 0),
      logError: (error) => env.Zotero?.logError?.(error),
    }),
    index: new IndexService(job, library, state, work),
    dispose: () => {
      connection.cancel();
      if (observer) env.Zotero?.Notifier?.unregisterObserver?.(observer);
    },
  };
}
