// Phase 0: the bundled tokenizer inside Zotero: load time, speed, agreement with Python's counts,
// and how late the UI thread gets while counting in short slices (or in one go).

import { tokenCounter } from "../parsing/tokenizer.ts";
import type { Probe } from "./probes.ts";

const now = () => performance.now();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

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

/** params.counts: a JSON file {texts, counts} written by Python's tokenizer; params.n: how many to check. */
export const tokenizer: Probe = async (_env, params, log) => {
  const json = async (url: string) => (await fetch(url)).json();
  let t = now();
  const [tokenizerJson, tokenizerConfig] = await Promise.all([
    json("chrome://juena-zotero/content/tokenizer/tokenizer.json"),
    json("chrome://juena-zotero/content/tokenizer/tokenizer_config.json"),
  ]);
  const counter = tokenCounter(tokenizerJson, tokenizerConfig);
  const loadMs = Math.round(now() - t);
  log(`tokenizer loaded in ${loadMs} ms`);

  const { texts, counts } = JSON.parse(await IOUtils.readUTF8(params.counts!)) as { texts: string[]; counts: number[] };
  const n = Math.min(Number(params.n ?? 2000), texts.length);
  // The Unicode edge cases sit at the end of the file: always include them.
  const picks = [...Array(n - 14).keys(), ...Array.from({ length: 14 }, (_, i) => texts.length - 14 + i)];

  // In slices: at most ~8 ms of counting before giving the UI thread a turn.
  const stopSliced = jankMeter();
  let mismatches = 0;
  let tokens = 0;
  t = now();
  let sliceStart = now();
  for (const i of picks) {
    const c = counter.count(texts[i]!);
    tokens += c;
    if (c !== counts[i]) mismatches++;
    if (now() - sliceStart > 8) {
      await sleep(0);
      sliceStart = now();
    }
  }
  const slicedMs = Math.round(now() - t);
  const slicedJank = stopSliced();
  log(`${picks.length} texts (${tokens} tokens) in ${slicedMs} ms, in slices; ${mismatches} differ from Python`);

  // In one go, for comparison: 200 texts without yielding.
  const stopBlocking = jankMeter();
  await sleep(30);
  t = now();
  for (const i of picks.slice(0, 200)) counter.count(texts[i]!);
  const blockingMs = Math.round(now() - t);
  await sleep(30);
  const blockingJank = stopBlocking();
  return {
    loadMs,
    checked: picks.length,
    tokens,
    mismatches,
    slicedMs,
    tokensPerSecond: Math.round((tokens / slicedMs) * 1000),
    slicedJank,
    oneGo200TextsMs: blockingMs,
    oneGoJank: blockingJank,
  };
};
