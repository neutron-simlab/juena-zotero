// Phase 4 probes: the full agent inside Zotero against Blablador, over a probe index of the parity
// library (dev builds only). `agent-index` builds that index once through the real pipeline (live
// extraction, worker chunking, document.md), taking the papers' vectors from the parity run's stored
// embeddings instead of calling Blablador again; queries and reranking do call Blablador.
// `agent-ask` asks questions; `agent-clean` deletes the probe index.

import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { RECURSION_LIMIT, SqliteSaver } from "@juena-zotero/core";
import { BlabladorEmbedder, BlabladorReranker, type Embedder, SqliteStore } from "@juena-zotero/rag";
import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import { buildZoteroAgent, zoteroMiddleware, zoteroTools } from "../agent/factory.ts";
import { LEVELS, thinkingLevelMiddleware } from "../agent/levels.ts";
import { SYSTEM, scopedSystemPrompt } from "../agent/prompt.ts";
import { LIBRARY, buildScope } from "../agent/scope.ts";
import { geckoDocumentFiles } from "../indexing/documents.ts";
import { Indexer } from "../indexing/indexer.ts";
import { IndexJob } from "../indexing/job.ts";
import { ZoteroLibrary } from "../library/zotero.ts";
import { zoteroChunker } from "../parsing/zoteroChunker.ts";
import { devSettings, parityDir } from "./devSettings.ts";
import type { Probe } from "./probes.ts";

const parity = parityDir;
const DIM = 4096;
const now = () => performance.now();

/** Documents from the parity run's stored vectors (chunk text → row); queries from Blablador. */
async function storedVectorsEmbedder(blablador: BlabladorEmbedder): Promise<Embedder> {
  const row = new Map<string, number>();
  (await IOUtils.readUTF8(parity("sdt", "sdt_chunks.jsonl"))).trim().split("\n").forEach((line, i) => row.set((JSON.parse(line) as { text: string }).text, i));
  const file = parity("sdt", "sdt_emb.f32");
  return {
    metadata: blablador.metadata,
    async embed_documents(texts) {
      const out: number[][] = [];
      for (const text of texts) {
        const i = row.get(text);
        if (i === undefined) throw new Error(`no stored vector for a chunk starting ${JSON.stringify(text.slice(0, 60))}`);
        const bytes = await IOUtils.read(file, { offset: i * DIM * 4, maxBytes: DIM * 4 });
        out.push(Array.from(new Float32Array(bytes.buffer, bytes.byteOffset, DIM)));
      }
      return out;
    },
    embed_query: (text, signal) => blablador.embed_query(text, signal),
  };
}

async function probeStore(env: Parameters<Probe>[0]) {
  const settings = await devSettings(env.fetch);
  const blablador = new BlabladorEmbedder({ apiKey: settings.apiKey, baseURL: settings.baseURL, fetch: env.fetch, queryInstruction: null });
  const reranker = new BlabladorReranker({ apiKey: settings.apiKey, baseURL: settings.baseURL, fetch: env.fetch });
  const db = await openGeckoDb(PathUtils.join(env.dataDir, "probe-agent.sqlite"));
  const store = await SqliteStore.open(db, { embedder: await storedVectorsEmbedder(blablador), reranker });
  return { settings, db, store, files: geckoDocumentFiles(PathUtils.join(env.dataDir, "probe-agent-documents")) };
}

export const agentIndex: Probe = async (env, _params, log, signal) => {
  const library = new ZoteroLibrary(env.Zotero);
  const { db, store, files } = await probeStore(env);
  try {
    const keys = (await IOUtils.readUTF8(parity("sdt", "keys.txt"))).trim().split("\n");
    const itemKeys: string[] = [];
    for (const key of keys) {
      const attachment = await env.Zotero.Items.getByLibraryAndKeyAsync(env.Zotero.Libraries.userLibraryID, key);
      itemKeys.push(attachment.parentKey || key);
    }
    const job = new IndexJob(library, new Indexer({ library, store, files, chunker: zoteroChunker() }), {
      onProgress: (s, _t, outcome) => s.done % 25 === 0 && log(`${s.done}/${s.total}: ${outcome}`),
    });
    const t = now();
    job.begin(null, [...new Set(itemKeys)], true);
    const status = structuredClone(await job.run(null, [...new Set(itemKeys)], signal));
    const result = { ms: Math.round(now() - t), state: status.state, total: status.total, indexed: status.indexed, unchanged: status.unchanged, errors: status.errors.slice(0, 5), sources: (await store.list_sources()).length, chunks: Number((await db.run("SELECT COUNT(*) AS n FROM chunks"))[0]?.get("n")) };
    log(`agent-index: ${JSON.stringify(result)}`);
    return result;
  } finally {
    await db.close();
  }
};

const CITE = /\]\(\/api\/zotero\/open\?item=([A-Z0-9]{8})(?:&page=(\d+))?(?:&chunk=(\d+))?\)/g;
const CJK = /[぀-ヿ㐀-鿿가-힯]/g;

export const agentAsk: Probe = async (env, params, log, signal) => {
  const library = new ZoteroLibrary(env.Zotero);
  const { settings, db, store, files } = await probeStore(env);
  try {
    const saver = new SqliteSaver(db);
    const deps = { library, store, files, saver, settings: () => settings, tavilyKey: () => null, fetch: env.fetch, uploads: { read: async () => null } };
    // params.without: middleware names to leave out (finding what misbehaves inside Zotero).
    const without = new Set((params.without ?? "").split(",").filter(Boolean));
    let middleware = zoteroMiddleware(deps).filter((m) => !without.has((m as { name: string }).name));
    let tools = zoteroTools(deps);
    // params.variant=before: the agent as it was before library_survey (no tool, no mention of it).
    if (params.variant === "before") {
      tools = tools.filter((t) => t.name !== "library_survey");
      const system = SYSTEM.replace(/^2\. For questions across many papers.*\n/m, "")
        .replace(" `library_search` matches words, not meaning: do not use it to find papers about a topic.", "")
        .replace(/^([3-9])\. /gm, (_m, n) => `${Number(n) - 1}. `);
      const deep = LEVELS.deep!;
      const strategy = deep.strategy
        .replace(" Over a collection or the whole library, start with `library_survey` to see which papers matter.", "")
        .replace(" (`library_survey` to find papers, `library_retrieve` to find passages)", "");
      const levels = { ...LEVELS, deep: { ...deep, strategy } };
      middleware = middleware.map((m) => {
        const name = (m as { name: string }).name;
        if (name === "ZoteroSystemPrompt") return scopedSystemPrompt(system, () => false);
        if (name === "ThinkingLevel") return thinkingLevelMiddleware({ webAvailable: () => false, levels });
        return m;
      });
    }
    const agent = buildZoteroAgent(deps, middleware, tools);
    const q = params.q ?? "How does Search-R1 treat retrieved tokens in the RL loss?";
    const scope = params.collection ? await buildScope(library, { collectionKey: params.collection }) : params.items ? await buildScope(library, { itemKeys: params.items.split(",") }) : LIBRARY;
    const runs: unknown[] = [];
    for (let i = 0; i < Number(params.runs ?? 1); i++) {
      const threadId = `probe-${Date.now()}-${i}`;
      const t = now();
      let result: any;
      let error: string | null = null;
      const config = { configurable: { thread_id: threadId }, context: { model: params.model, level: params.level ?? "balanced", scope }, recursionLimit: RECURSION_LIMIT, signal };
      try {
        // Step by step, so a slow or stuck step shows in the log as it happens.
        let last = now();
        const stream = await agent.stream({ messages: [new HumanMessage(q)] }, { ...config, streamMode: "updates" });
        for await (const update of stream) {
          for (const [node, value] of Object.entries(update as Record<string, any>)) {
            const msgs: any[] = value?.messages ?? [];
            const what = msgs.map((m) => (m.tool_calls?.length ? `calls ${m.tool_calls.map((c: any) => c.name).join(",")}` : ToolMessage.isInstance(m) ? `result ${m.name} (${String(m.content).length} chars)` : `text ${String(m.content).length} chars`)).join("; ");
            log(`  +${Math.round((now() - last) / 100) / 10}s ${node}: ${what}`);
            last = now();
          }
        }
        result = (await agent.getState({ configurable: { thread_id: threadId } })).values;
        result.__interrupt__ = (await agent.getState({ configurable: { thread_id: threadId } })).tasks.flatMap((t: any) => t.interrupts ?? []);
      } catch (e) {
        error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
      }
      const messages: any[] = result?.messages ?? [];
      const answer = String(messages.at(-1)?.content ?? "");
      const toolText = messages.filter((m) => ToolMessage.isInstance(m)).map((m) => String(m.content)).join("\n");
      const cites = [...answer.matchAll(CITE)];
      const cjk = (answer.match(CJK) ?? []).length;
      const toolCounts: Record<string, number> = {};
      for (const m of messages) for (const c of m.tool_calls ?? []) toolCounts[c.name] = (toolCounts[c.name] ?? 0) + 1;
      runs.push({
        papersCited: new Set(cites.map((c) => c[1])).size,
        toolCounts,
        seconds: Math.round((now() - t) / 100) / 10,
        error,
        interrupted: Boolean(result?.__interrupt__?.length),
        tools: messages.flatMap((m) => m.tool_calls ?? []).map((c: any) => `${c.name}(${JSON.stringify(c.args).slice(0, 80)})`),
        citations: cites.length,
        citationsFromTools: cites.filter((c) => toolText.includes(c[0].slice(2))).length,
        cjkShare: answer.length ? Math.round((cjk / answer.length) * 1000) / 1000 : 0,
        answer: answer.slice(0, Number(params.chars ?? 600)),
      });
      log(`run ${i + 1}: ${JSON.stringify(runs.at(-1)).slice(0, 300)}`);
      await saver.deleteThread(threadId);
    }
    return { q, variant: params.variant ?? "now", level: params.level ?? "balanced", model: params.model ?? "(default)", scope: scope.description, runs };
  } finally {
    await db.close();
  }
};

export const agentClean: Probe = async (env) => {
  const path = PathUtils.join(env.dataDir, "probe-agent.sqlite");
  for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  await IOUtils.remove(PathUtils.join(env.dataDir, "probe-agent-documents"), { recursive: true, ignoreAbsent: true });
  return { removed: true };
};

/** The chat model alone inside Zotero: plain, streamed, and with the agent's tools bound. */
export const modelPing: Probe = async (env, _params, log) => {
  const settings = await devSettings(env.fetch);
  const { buildChatModel, DEFAULT_MODEL } = await import("@juena-zotero/core");
  const { makeTools } = await import("../agent/tools.ts");
  const { FakeLibrary, fakeFiles, fakeStore } = await import("../agent/testing.ts");
  const tools = makeTools({ library: new FakeLibrary(), store: fakeStore(), files: fakeFiles() });
  const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms / 1000} s`)), ms))]);
  const out: Record<string, string> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    const t = now();
    try {
      const r: any = await within(fn(), 45_000);
      out[name] = `${Math.round(now() - t)} ms: ${JSON.stringify(r?.tool_calls?.length ? r.tool_calls.map((c: any) => c.name) : String(r?.content ?? r).slice(0, 60))}`;
    } catch (e) {
      out[name] = `${Math.round(now() - t)} ms: FAILED ${e instanceof Error ? e.message : e}`;
    }
    log(`${name}: ${out[name]}`);
  };
  const f = settings.fetch ?? fetch;
  const body = (stream: boolean) => JSON.stringify({ model: DEFAULT_MODEL, messages: [{ role: "user", content: "Say OK." }], max_tokens: 50, stream, chat_template_kwargs: { thinking: false } });
  const headers = { "Content-Type": "application/json", Authorization: `Bearer ${settings.apiKey}` };
  await step("rawPlain", async () => (await (await f(`${settings.baseURL}/chat/completions`, { method: "POST", headers, body: body(false) })).json()).choices?.[0]?.message?.content);
  await step("rawStream", async () => {
    const response = await f(`${settings.baseURL}/chat/completions`, { method: "POST", headers, body: body(true) });
    const reader = response.body!.getReader();
    let text = "";
    let chunks = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks++;
      text += new TextDecoder().decode(value);
    }
    return `${response.status}, ${chunks} chunks, ends ${JSON.stringify(text.slice(-40))}`;
  });
  const { ChatOpenAI } = await import("@langchain/openai");
  const plainModel = new ChatOpenAI({ model: DEFAULT_MODEL, apiKey: settings.apiKey, streaming: false, maxRetries: 0, timeout: 40_000, configuration: { baseURL: settings.baseURL, dangerouslyAllowBrowser: true, fetch: f } });
  await step("chatOpenAINoStream", () => plainModel.invoke("Say OK."));
  const model = buildChatModel(settings, DEFAULT_MODEL, "quick", 0);
  await step("streamIterate", async () => {
    let n = 0;
    let text = "";
    for await (const chunk of await model.stream("Say OK.")) {
      n++;
      text += String(chunk.content);
    }
    return `${n} chunks: ${text}`;
  });
  await step("invokeWithTokenCallback", () => model.invoke("Say OK.", { callbacks: [{ handleLLMNewToken() {} }] }));
  await step("invokeWithSignal", () => model.invoke("Say OK.", { signal: AbortSignal.timeout(40_000) }));
  await step("invoke", () => model.invoke("Say OK."));
  if (_params.tools) {
    await step("withTools1", () => model.bindTools([tools[3]!]).invoke("Search my papers for diffusion."));
    await step("withTools8", () => model.bindTools(tools).invoke("Search my papers for diffusion."));
  }
  return out;
};

/** The conversation folders on Firefox's IOUtils: written, appended, read back, removed. */
export const history: Probe = async (env) => {
  const { geckoHistoryFiles, historyBackend } = await import("../agent/history.ts");
  const root = PathUtils.join(env.dataDir, "probe-conversations");
  const files = geckoHistoryFiles(root);
  const backend = historyBackend(files, "chat-7");
  const path = "/conversation_history/session-1.md";
  const result: Record<string, unknown> = {};
  try {
    result.write = await backend.write(path, "## Summarized at A\n\nfact 0\n\n");
    const [download] = await backend.downloadFiles([path]);
    const appended = new Uint8Array([...download!.content!, ...new TextEncoder().encode("## Summarized at B\n\nfact 1\n\n")]);
    result.upload = await backend.uploadFiles([[path, appended]]);
    result.readBack = await backend.read(path);
    result.missing = await backend.downloadFiles(["/conversation_history/none.md", "/../escape.md"]);
    result.onDisk = (await IOUtils.getChildren(PathUtils.join(root, "chat-7"))).map((p) => PathUtils.filename(p));
    await files.removeThread("chat-7");
    result.afterRemove = await IOUtils.exists(PathUtils.join(root, "chat-7"));
  } finally {
    await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
  }
  return result;
};

/** Which privileged globals the engine's window has (for settings, uploads and ids). */
export const globals: Probe = async (env) => {
  const g = globalThis as any;
  return {
    Services: typeof g.Services,
    logins: typeof g.Services?.logins,
    searchLoginsAsync: typeof g.Services?.logins?.searchLoginsAsync,
    Components: typeof g.Components,
    loginInfo: (() => { try { return typeof g.Components.Constructor("@mozilla.org/login-manager/loginInfo;1", g.Components.interfaces.nsILoginInfo, "init"); } catch (e) { return String(e); } })(),
    createImageBitmap: typeof g.createImageBitmap,
    getRandomValues: typeof g.crypto?.getRandomValues,
    randomUUID: typeof g.crypto?.randomUUID,
    zoteroPrefs: typeof env.Zotero?.Prefs?.get,
  };
};
