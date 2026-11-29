/// <reference path="../../sqlite/src/gecko.d.ts" />
// JüNA for Zotero's engine: one instance per Zotero process, started by the plugin's bootstrap in a
// hidden chrome window (Firefox's HiddenFrame). Windows reach it as Zotero.JuenaZotero.engine.

import type { HostEnv } from "./host.ts";
import { PROBES } from "./dev/probes.ts";
import { Work } from "./work.ts";
import { systemFetch } from "./net.ts";
import type { Db } from "@juena-zotero/sqlite";
import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import { type EngineServices, createServices } from "./services/index.ts";
import { type EngineApi, engineApi } from "./api.ts";

declare const __JUENA_DEV_ENV_FILE__: string;

export type { HostEnv } from "./host.ts";

export interface ProbeStatus {
  busy: boolean;
  name: string | null;
  error: string | null;
  results: Record<string, unknown>;
  log: string[];
}

export interface Engine {
  readonly version: string;
  readonly startedAt: string;
  /** Close everything the engine holds (database, jobs, runs). Safe to call twice. */
  close(): Promise<void>;
  /** Dev builds: start a Phase 0 probe (returns at once) and read its state. */
  probe(name: string, params: Record<string, string>): { started: boolean; reason?: string };
  probeStatus(): ProbeStatus;
  /** The services the panel uses, built on first use. */
  services(): Promise<EngineServices>;
  /** What the windows call (JSON strings in and out). */
  api(): EngineApi;
}

export async function startEngine(env: HostEnv): Promise<Engine> {
  const startedAt = new Date().toISOString();
  env.fetch = systemFetch();
  const state: ProbeStatus = { busy: false, name: null, error: null, results: {}, log: [] };
  const log = (line: string) => {
    state.log.push(`${new Date().toTimeString().slice(0, 8)} ${line}`);
    if (state.log.length > 200) state.log.splice(0, state.log.length - 200);
    env.log(line);
  };
  let closed = false;
  let api: EngineApi | null = null;
  const work = new Work();
  // The engine's database, opened on first use.
  let db: Promise<Db> | null = null;
  const database = () => (db ??= openGeckoDb(PathUtils.join(env.dataDir, "juena.sqlite")));
  let services: Promise<EngineServices> | null = null;
  let built: EngineServices | null = null;
  const servicesNow = () => {
    if (closed) return Promise.reject(new Error("the engine is closed"));
    services ??= database().then((d) => createServices(env, d, work)).then((s) => (built = s));
    // A failure (e.g. the database could not open) is tried again on the next call.
    void services.catch(() => (services = null));
    return services;
  };

  // Probes that need the engine's own pieces.
  const enginePieces: Record<string, (params: Record<string, string>, log: (line: string) => void) => Promise<Record<string, unknown>>> = {
    // The windows' API, called as engineClient does (JSON in and out), with JüNA's real settings.
    api: async () => {
      const a = (api ??= engineApi(servicesNow, () => built, (e) => env.Zotero?.logError?.(e)));
      const call = async (method: string, ...args: unknown[]) => JSON.parse(await a.call(method, JSON.stringify(args)));
      const status = await call("getStatus");
      const collections = await call("listCollections");
      const first = collections.ok?.find((c: { num_items: number }) => c.num_items > 3);
      const items = first ? await call("listItems", first.key) : null;
      const item = await call("getItem", "H3QPVGWW");
      return {
        status: status.ok ? { mode: status.ok.mode, problems: status.ok.problems, keySet: status.ok.settings.api_key_set } : status.error,
        options: (await call("getOptions")).ok?.models?.length,
        collections: collections.ok?.length,
        items: items?.ok ? { total: items.ok.items.length, pdfs: items.ok.pdf_total, indexed: items.ok.pdf_indexed } : items?.error,
        item: item.ok ? { title: item.ok.title, pdfs: item.ok.pdfs } : item.error,
        threads: (await call("listThreads", { kind: "library" })).ok?.length,
        indexState: Object.keys((await call("getIndexState")).ok?.items ?? {}).length,
        indexStatus: (await call("getIndexStatus")).ok?.state,
        missingItem: (await call("getItem", "ZZZZ9999")).error,
        badIndexTarget: (await call("startIndex", {})).error,
        unknownMethod: (await call("nope")).error,
        // (Deleted again below: the probe leaves no chat in JüNA's database.)
        streamWithoutKey: await new Promise((resolve) => {
          const events: string[] = [];
          void a.stream("stream", JSON.stringify({ message: "hi", thread_id: `probe-${Date.now()}` }), "probe-run", (json) => events.push(json)).then((r) => resolve({ result: JSON.parse(r), events: events.map((e) => JSON.parse(e).type + (JSON.parse(e).content && typeof JSON.parse(e).content === "string" ? `: ${JSON.parse(e).content}` : "")) }));
        }),
        probeChatsDeleted: await (async () => {
          const ids = ((await call("listChats", 100)).ok ?? []).map((c: { thread_id: string }) => c.thread_id).filter((id: string) => id.startsWith("probe-"));
          for (const id of ids) await call("deleteChat", id);
          return ids.length;
        })(),
      };
    },
    // Network from the engine's hidden window: a public URL, then Blablador's model list (no key shown).
    net: async () => {
      const out: Record<string, unknown> = {};
      const attempt = async (label: string, url: string, init?: RequestInit) => {
        const t = performance.now();
        try {
          const r = await fetch(url, init);
          out[label] = { status: r.status, ms: Math.round(performance.now() - t) };
        } catch (e) {
          out[label] = { error: `${(e as Error)?.name}: ${(e as Error)?.message}`, cause: String((e as { cause?: unknown })?.cause ?? "") };
        }
      };
      await attempt("openalex", "https://api.openalex.org/works?per-page=1");
      const envText = await IOUtils.readUTF8(__JUENA_DEV_ENV_FILE__);
      const base = (envText.match(/^\s*BLABLADOR_BASE_URL\s*=\s*["']?([^"'\n]+)/m)?.[1] ?? "https://api.blablador.fz-juelich.de/v1").replace(/\/$/, "");
      const key = envText.match(/^\s*BLABLADOR_API_KEY\s*=\s*["']?([^"'\n]+)/m)?.[1] ?? "";
      out.base = base;
      out.keyLength = key.length;
      await attempt("blabladorModels", `${base}/models`, { headers: { Authorization: `Bearer ${key}` } });
      out.windowLocation = String((globalThis as any).location?.href ?? "");
      out.navigatorOnLine = (globalThis as any).navigator?.onLine;
      return out;
    },
    // Which fetch works from the engine: candidates, each with a streamed body read through getReader().
    "fetch-sources": async () => {
      const G = globalThis as any;
      const Cu = G.Components?.utils;
      const Services = G.Services;
      const candidates: Record<string, () => any> = {
        hiddenFrameWindow: () => G.fetch,
        appHiddenWindow: () => Services.appShell.hiddenDOMWindow?.fetch?.bind(Services.appShell.hiddenDOMWindow),
        mainWindow: () => env.Zotero.getMainWindow()?.fetch?.bind(env.Zotero.getMainWindow()),
        systemSandbox: () => {
          const sandbox = Cu.Sandbox(Services.scriptSecurityManager.getSystemPrincipal(), { wantGlobalProperties: ["fetch"] });
          return sandbox.fetch;
        },
      };
      const out: Record<string, unknown> = {};
      for (const [name, get] of Object.entries(candidates)) {
        const t = performance.now();
        try {
          const f = get();
          if (typeof f !== "function") {
            out[name] = "no fetch";
            continue;
          }
          const r = await f("https://api.openalex.org/works?per-page=2");
          const reader = r.body.getReader();
          let bytes = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            bytes += value.length;
          }
          out[name] = { status: r.status, bytes, ms: Math.round(performance.now() - t) };
        } catch (e) {
          out[name] = `${(e as Error)?.name}: ${(e as Error)?.message}`;
        }
      }
      return out;
    },
    // Set one of the plugin's own prefs (extensions.juena-zotero.*), e.g. engineChat=true.
  };

  await IOUtils.makeDirectory(env.dataDir, { createAncestors: true, ignoreExisting: true });
  env.log(`engine ${env.version} started (data in ${env.dataDir})`);

  return {
    version: env.version,
    startedAt,
    async close() {
      if (closed) return;
      closed = true;
      const summary = await work.closeAll(10_000);
      if (db) await (await db).close();
      env.log(`engine closed (stopped: ${summary.stopped.join(", ") || "nothing"}${summary.timedOut.length ? `; did not stop in time: ${summary.timedOut.join(", ")}` : ""})`);
    },
    probe(name, params) {
      if (!env.dev) return { started: false, reason: "not a dev build" };
      const piece = enginePieces[name];
      const run = piece ? (_e: HostEnv, params: Record<string, string>, l: (line: string) => void) => piece(params, l) : PROBES[name];
      if (!run) return { started: false, reason: `unknown probe ${name}; known: ${[...Object.keys(PROBES), ...Object.keys(enginePieces)].join(", ")}` };
      if (state.busy) return { started: false, reason: `busy with ${state.name}` };
      state.busy = true;
      state.name = name;
      state.error = null;
      log(`— ${name}`);
      const t = performance.now();
      work
        .start(`probe ${name}`, (signal) => run(env, params, log, signal))
        .then((result) => {
          state.results[name] = result;
          log(`— ${name} done in ${Math.round(performance.now() - t)} ms`);
        })
        .catch((e) => {
          state.error = `${name}: ${(e as Error)?.stack ?? e}`;
          log(`ERROR ${state.error}`);
        })
        .finally(() => {
          state.busy = false;
        });
      return { started: true };
    },
    probeStatus: () => JSON.parse(JSON.stringify(state)),
    services: servicesNow,
    api: () => (api ??= engineApi(servicesNow, () => built, (e) => env.Zotero?.logError?.(e))),
  };
}
