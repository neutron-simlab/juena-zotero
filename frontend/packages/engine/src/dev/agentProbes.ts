// Phase 0 probes of the agent inside Zotero, with a scripted model (no network): a pending question
// across a plugin reload, two runs at once while an indexing-like job writes and computes, and a
// window closed in the middle of an answer.

import { HumanMessage, ToolMessage } from "@langchain/core/messages";
import { Command } from "@langchain/langgraph";
import { FakeToolCallingModel, createAgent, tool } from "langchain";
import { z } from "zod";
import { Chats, RECURSION_LIMIT, SqliteSaver, askUserTool } from "@juena-zotero/core";
import { openGeckoDb } from "@juena-zotero/sqlite/gecko";
import type { Probe } from "./probes.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now();

type Call = { name: string; args: Record<string, unknown>; id: string };

function scriptedAgent(db: Awaited<ReturnType<typeof openGeckoDb>>, script: Call[][], toolMs: number): any {
  const retrieve = tool(
    async ({ query }) => {
      await sleep(toolMs);
      return `passages about ${query}`;
    },
    { name: "library_retrieve", description: "Search the papers.", schema: z.object({ query: z.string() }) },
  );
  return createAgent({
    model: new FakeToolCallingModel({ toolCalls: script }),
    tools: [retrieve, askUserTool("zotero")],
    checkpointer: new SqliteSaver(db),
  });
}

const pendingOf = async (agent: any, threadId: string) =>
  (await agent.getState({ configurable: { thread_id: threadId } })).tasks.flatMap((t: any) => t.interrupts ?? []);

const ASK = (id: string, question: string): Call[] => [{ name: "ask_user", args: { question, options: ["PPO", "GRPO"] }, id }];

/** Measures how late a 10 ms timer fires on Zotero's UI thread while work runs. */
function jankMeter() {
  let last = now();
  let worst = 0;
  let over50 = 0;
  const timer = setInterval(() => {
    const t = now();
    const late = t - last - 10;
    if (late > worst) worst = late;
    if (late > 50) over50++;
    last = t;
  }, 10);
  return () => {
    clearInterval(timer);
    return { worstLateMs: Math.round(worst), timesOver50ms: over50 };
  };
}

const probeDbPath = (dataDir: string, name: string) => PathUtils.join(dataDir, `probe-${name}.sqlite`);
async function freshDb(dataDir: string, name: string) {
  const path = probeDbPath(dataDir, name);
  for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  return openGeckoDb(path);
}

/** Step 1 of the restart test: run until the agent asks, then close. Reload the plugin, then run checkpoint-resume. */
export const checkpointStart: Probe = async (env, _params, log) => {
  const db = await freshDb(env.dataDir, "restart");
  try {
    const agent = scriptedAgent(db, [ASK("q1", "PPO or GRPO?"), []], 0);
    await agent.invoke({ messages: [new HumanMessage("Explain Search-R1")] }, { configurable: { thread_id: "restart" } });
    const pending = await pendingOf(agent, "restart");
    log(`asked before the reload: ${JSON.stringify(pending.map((p: any) => p.value?.question))}`);
    return { pendingBefore: pending.map((p: any) => p.value) };
  } finally {
    await db.close();
  }
};

/** Step 2: in a fresh engine (after the reload), find the question and resume it. */
export const checkpointResume: Probe = async (env, _params, log) => {
  const path = probeDbPath(env.dataDir, "restart");
  if (!(await IOUtils.exists(path))) throw new Error("run checkpoint-start first");
  const db = await openGeckoDb(path);
  try {
    const agent = scriptedAgent(db, [ASK("q1", "PPO or GRPO?"), []], 0);
    const pending = await pendingOf(agent, "restart");
    log(`found after the reload: ${JSON.stringify(pending.map((p: any) => p.value?.question))}`);
    await agent.invoke(new Command({ resume: "GRPO" }), { configurable: { thread_id: "restart" } });
    const state = await agent.getState({ configurable: { thread_id: "restart" } });
    const answer = state.values.messages.filter((m: unknown) => ToolMessage.isInstance(m)).at(-1)?.content;
    return { pendingAfterReload: pending.map((p: any) => p.value), answerAfterResume: answer, pendingAtEnd: (await pendingOf(agent, "restart")).length };
  } finally {
    await db.close();
    for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  }
};

/** Two answers at once, each asking a question, while an indexing-like job writes rows and burns CPU. */
export const concurrency: Probe = async (env, params, log) => {
  const toolMs = Number(params.toolMs ?? 40);
  const db = await freshDb(env.dataDir, "concurrency");
  const indexDb = await freshDb(env.dataDir, "indexing");
  const stopJank = jankMeter();
  try {
    const script = (tag: string): Call[][] => [
      ...[1, 2, 3, 4].map((i) => [{ name: "library_retrieve", args: { query: `${tag}${i}` }, id: `${tag}${i}` }]),
      ASK(`${tag}q`, `Question for ${tag}?`),
      [],
    ];
    const a = scriptedAgent(db, script("A"), toolMs);
    const b = scriptedAgent(db, script("B"), toolMs);

    const indexing = (async () => {
      await indexDb.run("CREATE TABLE rows (id INTEGER PRIMARY KEY, text TEXT, bits BLOB)");
      const bits = new Uint8Array(512);
      let busyMs = 0;
      for (let batch = 0; batch < 10; batch++) {
        await indexDb.transaction(async () => {
          for (let i = 0; i < 500; i++) await indexDb.run("INSERT INTO rows (text, bits) VALUES (?, ?)", [`chunk ${batch}-${i}`, bits]);
        });
        // Stand-in for tokenizing a paper on the UI thread.
        const t = now();
        while (now() - t < 15) Math.sqrt(Math.random());
        busyMs += 15;
        await sleep(0);
      }
      return busyMs;
    })();

    const t = now();
    const [, , busyMs] = await Promise.all([
      a.invoke({ messages: [new HumanMessage("run A")] }, { configurable: { thread_id: "A" } }),
      b.invoke({ messages: [new HumanMessage("run B")] }, { configurable: { thread_id: "B" } }),
      indexing,
    ]);
    const firstLegMs = Math.round(now() - t);
    const pendingA = await pendingOf(a, "A");
    const pendingB = await pendingOf(b, "B");
    log(`both asked after ${firstLegMs} ms: A=${pendingA[0]?.value?.question} B=${pendingB[0]?.value?.question}`);
    await Promise.all([
      a.invoke(new Command({ resume: "for A" }), { configurable: { thread_id: "A" } }),
      b.invoke(new Command({ resume: "for B" }), { configurable: { thread_id: "B" } }),
    ]);
    const tools = async (agent: any, id: string) =>
      (await agent.getState({ configurable: { thread_id: id } })).values.messages
        .filter((m: unknown) => ToolMessage.isInstance(m))
        .map((m: any) => String(m.content));
    const toolsA = await tools(a, "A");
    const toolsB = await tools(b, "B");
    return {
      firstLegMs,
      indexingBusyMs: busyMs,
      questionA: pendingA[0]?.value?.question,
      questionB: pendingB[0]?.value?.question,
      toolsA,
      toolsB,
      noCrossTalk: toolsA.every((s: string) => !s.includes("B")) && toolsB.every((s: string) => !s.includes("about A")),
      jank: stopJank(),
    };
  } finally {
    stopJank();
    await db.close();
    await indexDb.close();
    for (const name of ["concurrency", "indexing"]) {
      const path = probeDbPath(env.dataDir, name);
      for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
    }
  }
};

/**
 * A window that is listening to an answer is closed half-way: the engine must stop the run cleanly.
 * Gecko keeps a closed chrome window's functions callable, so the engine cannot detect the closing
 * itself: the window's proxy cancels its runs on `unload` (and a call that throws also cancels).
 */
export const windowClose: Probe = async (env, _params, log) => {
  const Cu = (globalThis as any).Components?.utils;
  const isDead = (fn: unknown) => Boolean(Cu?.isDeadWrapper?.(fn));
  // A global in privileged windows (Services.sys.mjs is gone in Firefox 140).
  const Services = (globalThis as any).Services;
  // The query defeats Gecko's chrome cache, which keeps serving a rebuilt file's old copy.
  const win = Services.ww.openWindow(null, `chrome://juena-zotero/content/dev/probe-window.xhtml?v=${Date.now()}`, "_blank", "chrome,dialog=no,width=320,height=160", null);
  for (let i = 0; i < 100 && !win.onEngineEvent; i++) await sleep(50);
  if (!win.onEngineEvent) throw new Error("the probe window did not load");
  const listener = win.onEngineEvent;
  let cancelledByWindow = false;

  const db = await freshDb(env.dataDir, "window");
  const controller = new AbortController();
  let delivered = 0;
  let deadSeen = false;
  let errorName = "none";
  win.onClosing(() => {
    cancelledByWindow = true;
    controller.abort();
  });
  try {
    const calls: Call[][] = [...Array(8).keys()].map((i) => [{ name: "library_retrieve", args: { query: `q${i}` }, id: `w${i}` }]);
    const agent = scriptedAgent(db, [...calls, []], 100);
    const stream = await agent.stream({ messages: [new HumanMessage("long answer")] }, {
      configurable: { thread_id: "window" }, streamMode: ["updates"], signal: controller.signal,
    });
    for await (const [, chunk] of stream) {
      if (isDead(listener)) {
        deadSeen = true;
        controller.abort();
        continue;
      }
      try {
        listener(JSON.stringify(Object.keys(chunk)));
        delivered++;
      } catch (e) {
        // A closed window's functions throw "can't access dead object".
        deadSeen = true;
        controller.abort();
      }
      if (delivered === 3) {
        log("closing the window after 3 events");
        win.close();
      }
    }
  } catch (e) {
    errorName = String((e as Error)?.name ?? e);
  }
  const state = await scriptedAgent(db, [[]], 0).getState({ configurable: { thread_id: "window" } });
  await db.close();
  const path = probeDbPath(env.dataDir, "window");
  for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  return {
    eventsDelivered: delivered,
    cancelledByWindowUnload: cancelledByWindow,
    deadWrapperSeen: deadSeen,
    runEndedWith: errorName,
    messagesSaved: state.values.messages?.length ?? 0,
  };
};

/**
 * The chats store and checkpoint pruning on Gecko's SQLite: a question is asked, the chat is
 * pruned and still resumes; after the answer it is pruned to one checkpoint; the transcript comes
 * from it; deleting removes everything.
 */
export const chats: Probe = async (env, _params, log) => {
  const db = await freshDb(env.dataDir, "chats");
  const saver = new SqliteSaver(db);
  const store = new Chats(db, saver);
  const agent: any = createAgent({
    model: new FakeToolCallingModel({ toolCalls: [ASK("q1", "PPO or GRPO?"), []] }),
    tools: [askUserTool("zotero")],
    checkpointer: saver,
  });
  const config = { configurable: { thread_id: "probe-chat" }, recursionLimit: RECURSION_LIMIT };
  const count = async (table: string) => Number((await db.run(`SELECT COUNT(*) AS n FROM ${table} WHERE thread_id = 'probe-chat'`))[0]?.get("n"));
  const result: Record<string, unknown> = {};
  try {
    await store.create("probe-chat", "zotero", "Probe");
    await store.beginTurn("probe-chat", "zotero");
    await agent.invoke({ messages: [new HumanMessage("Explain Search-R1")] }, config);
    result.checkpointsBeforePrune = await count("checkpoints");
    await saver.prune("probe-chat");
    result.checkpointsWhileAsking = await count("checkpoints");
    result.pendingAfterPrune = (await pendingOf(agent, "probe-chat")).map((i: any) => i.value?.question);
    await agent.invoke(new Command({ resume: "GRPO" }), config);
    await saver.prune("probe-chat");
    result.checkpointsAfterAnswer = await count("checkpoints");
    result.writesAfterAnswer = await count("checkpoint_writes");
    const chat = (await store.get("probe-chat")) as { title: string; messages: { type: string }[] };
    result.title = chat.title;
    result.transcript = chat.messages.map((m) => m.type);
    result.listed = (await store.list()).map((c) => c.thread_id);
    await store.delete("probe-chat");
    result.checkpointsAfterDelete = await count("checkpoints");
    result.chatsAfterDelete = (await store.list()).length;
    log(`chats: ${JSON.stringify(result)}`);
    return result;
  } finally {
    await db.close();
    const path = probeDbPath(env.dataDir, "chats");
    for (const suffix of ["", "-wal", "-shm"]) await IOUtils.remove(path + suffix, { ignoreAbsent: true });
  }
};
