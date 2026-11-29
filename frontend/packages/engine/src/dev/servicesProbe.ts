// Phase 5 probe: every service inside Zotero on the real library, with Blablador and OpenAlex (dev
// builds only). It keeps out of JüNA's real settings and data: its own database and folders (deleted
// at the end), the dev key held in memory, and the login manager tried with a dummy secret under a
// probe-only name (removed again).

import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import { createServices } from "../services/index.ts";
import { loginManagerSecrets, zoteroPrefs } from "../services/settings.ts";
import { devSettings } from "./devSettings.ts";
import type { Probe } from "./probes.ts";

const PNG_1X1 = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));

export const services: Probe = async (env, params, log, signal) => {
  const root = PathUtils.join(env.dataDir, "probe-services");
  await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
  await IOUtils.makeDirectory(root, { createAncestors: true });
  const db = await openGeckoDb(PathUtils.join(root, "juena.sqlite"));
  const out: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => {
    const t = performance.now();
    try {
      out[name] = await fn();
    } catch (e) {
      out[name] = `FAILED ${(e as Error)?.name}: ${(e as Error)?.message}`;
    }
    log(`${name} (${Math.round(performance.now() - t)} ms): ${JSON.stringify(out[name]).slice(0, 220)}`);
  };
  try {
    // The login manager, with a dummy value under a probe-only name.
    await step("loginManager", async () => {
      const secrets = loginManagerSecrets("JüNA probe");
      await secrets.set("tavily", "dummy-value-1");
      await secrets.set("tavily", "dummy-value-2");
      const read = await secrets.get("tavily");
      await secrets.set("tavily", null);
      return { roundTrip: read === "dummy-value-2", removed: (await secrets.get("tavily")) === null };
    });
    await step("zoteroPrefs", async () => ({ readsEngineChatPref: typeof zoteroPrefs(env.Zotero).get("extensions.juena-zotero.engineChat") }));

    const dev = await devSettings(env.fetch);
    const prefs: Record<string, unknown> = { "extensions.juena-zotero.baseURL": dev.baseURL };
    const memory: Record<string, string> = { blablador: dev.apiKey };
    const s = await createServices(env, db, new (await import("../work.ts")).Work(), {
      dataDir: root,
      prefs: { get: (n) => prefs[n], set: (n, v) => void (prefs[n] = v) },
      secrets: { get: async (n) => memory[n] ?? null, set: async (n, v) => void (v ? (memory[n] = v) : delete memory[n]) },
    });
    const itemKey = params.item ?? "H3QPVGWW";
    await step("status", async () => {
      const st = await s.settings.status();
      return { mode: st.mode, problems: st.problems, keyShown: JSON.stringify(st).includes(dev.apiKey) };
    });
    await step("testModel", () => s.testModel({ model: "deepseek-v4.1-flash-at-hzdr" }));
    await step("options", async () => {
      const o = await s.options.options();
      return { default: o.default_model, models: o.models.map((m) => `${m.id}${m.available ? "" : " (not listed)"}`), web: o.web_search };
    });
    await step("collections", async () => (await s.browse.collections()).length);
    await step("item", () => s.browse.item(itemKey));
    await step("index", async () => {
      await s.index.start({ item_keys: [itemKey] });
      while (s.index.status().state === "running") {
        signal.throwIfAborted();
        await new Promise((r) => setTimeout(r, 200));
      }
      const st = s.index.status();
      return { state: st.state, indexed: st.indexed, errors: st.errors, itemState: (await s.index.items())[itemKey] };
    });
    const threadId = `probe-${Date.now()}`;
    let cite: RegExpExecArray | null = null;
    await step("chat", async () => {
      await s.chat.createChat(threadId, "Probe");
      await s.threads.setTurn(threadId, { item_keys: [itemKey], level: "quick", context: { kind: "paper", item_key: itemKey } });
      const events: any[] = [];
      await s.chat.stream({ message: params.q ?? "How are retrieved tokens treated in the loss?", thread_id: threadId }, (e) => events.push(e), signal);
      const answer = events.filter((e) => e.type === "message").map((e) => e.content.content).join("\n");
      cite = /\/api\/zotero\/open\?item=([A-Z0-9]{8})&page=(\d+)&chunk=(\d+)/.exec(answer);
      return { types: [...new Set(events.map((e) => (e.type === "status" ? `status:${e.phase}` : e.type)))], tokens: events.filter((e) => e.type === "token").length, errors: events.filter((e) => e.type === "error").map((e) => e.content), answer: answer.slice(0, 200) };
    });
    await step("passage", async () => {
      if (!cite) return "no cite with a chunk in the answer";
      const p = await s.passages.passage(cite[1]!, Number(cite[3]));
      return { page: p.page, rects: p.rects.length, page_height: p.page_height, sort_index: p.sort_index, quote: p.quote.slice(0, 60) };
    });
    await step("history", async () => ({
      paperThreads: (await s.threads.list({ kind: "paper", item_key: itemKey })).map((t) => t.thread_id === threadId),
      messages: ((await s.chat.getChat(threadId)) as any).messages.map((m: any) => m.type),
    }));
    await step("related", async () => {
      const r = await s.related.related(itemKey, "references", 5);
      return { source: r.source?.title, works: r.works.length, inLibrary: r.works.filter((w) => w.in_library).length };
    });
    await step("upload", async () => {
      const u = await s.uploads.save(PNG_1X1, "image/png");
      const refused = await s.uploads.save(Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), "image/png").then(() => "accepted!", (e) => e.message);
      return { id: u.id, url: s.uploads.url(u.id).slice(0, 30), brokenPng: refused };
    });
    await step("delete", async () => {
      await s.chat.deleteChat(threadId);
      return { threadsLeft: (await s.threads.list({ kind: "paper", item_key: itemKey })).length, folder: await IOUtils.exists(PathUtils.join(root, "conversations", threadId)) };
    });
    return out;
  } finally {
    await db.close();
    await IOUtils.remove(root, { recursive: true, ignoreAbsent: true });
  }
};
