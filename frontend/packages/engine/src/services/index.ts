// Every service the panel uses, built once per engine on the engine's database and Zotero, and
// rebuilt where they depend on the settings (models, embedder, reranker, agent) when those change.

import { BLABLADOR_BASE_URL, Chats, type ModelSettings, SqliteSaver, forgetChatModels } from "@juena-zotero/core";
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
import { IndexService } from "../indexing/service.ts";
import { IndexState } from "../indexing/state.ts";
import { ZoteroLibrary } from "../library/zotero.ts";
import { zoteroChunker } from "../parsing/zoteroChunker.ts";
import type { Work } from "../work.ts";
import { Browse } from "./browse.ts";
import { ChatService } from "./chat.ts";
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
  options: Options;
  browse: Browse;
  passages: Passages;
  related: Related;
  uploads: UploadStore;
  threads: Threads;
  chat: ChatService;
  index: IndexService;
}

/** Blablador's embedding model with the key and endpoint of the moment. */
function settingsEmbedder(current: () => SettingsValues, fetchImpl: typeof fetch): Embedder & { reset(): void } {
  let built: BlabladorEmbedder | null = null;
  const get = () => {
    const v = current();
    if (!v.api_key) throw new Error("No Blablador API key yet: add it in Zotero's Settings → JüNA.");
    built ??= new BlabladorEmbedder({ apiKey: v.api_key, baseURL: v.base_url, fetch: fetchImpl });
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
    built ??= new BlabladorReranker({ apiKey: v.api_key, baseURL: v.base_url, fetch: fetchImpl });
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
  const dir = (name: string) => PathUtils.join(options.dataDir ?? env.dataDir, name);
  const settings = new Settings(options.prefs ?? zoteroPrefs(env.Zotero), options.secrets ?? loginManagerSecrets());
  let current = await settings.values();
  const modelSettings = (): ModelSettings => ({ apiKey: current.api_key ?? "", baseURL: current.base_url || BLABLADOR_BASE_URL, fetch: fetchImpl });

  const library = new ZoteroLibrary(env.Zotero);
  const embedder = settingsEmbedder(() => current, fetchImpl);
  const reranker = settingsReranker(() => current, fetchImpl);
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
  const job = new IndexJob(library, new Indexer({ library, store, files, chunker: zoteroChunker() }), { maxPages: current.max_pages, state });

  let agent: ZoteroAgent | null = null;
  const agentNow = () =>
    (agent ??= buildZoteroAgent({ library, store, files, uploads, saver, history, settings: modelSettings, tavilyKey: () => current.tavily_key, fetch: fetchImpl }));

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

  return {
    settings,
    testModel: async (payload) => checkModel(await settings.resolve(payload), fetchImpl),
    options: new Options(settings, fetchImpl),
    browse: new Browse(library, store, async () => current.max_pages),
    passages: new Passages(library, store),
    related: new Related(library, fetchImpl),
    uploads,
    threads,
    chat: new ChatService({
      chats, saver, threads, uploads, work, agent: agentNow,
      hasKey: async () => Boolean(current.api_key),
      defaultModel: () => current.model,
      logError: (error) => env.Zotero?.logError?.(error),
    }),
    index: new IndexService(job, library, state, work),
  };
}
