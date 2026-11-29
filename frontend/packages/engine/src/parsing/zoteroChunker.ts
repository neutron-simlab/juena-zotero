// The indexer's chunker inside Zotero: a ChromeWorker running content/chunk-worker.js, given the
// tokenizer bundled in the add-on.

import { type BlockChunker, inProcessChunker, workerChunker } from "./blockChunker.ts";
import { bundledTokenCounter } from "./tokenizer.ts";

const CONTENT = "chrome://juena-zotero/content/";

export function zoteroChunker(): BlockChunker {
  const Worker = (globalThis as any).ChromeWorker ?? (globalThis as any).Worker;
  // No worker here (should not happen in Zotero): chunk on this thread rather than not at all.
  if (!Worker) return inProcessChunker(bundledTokenCounter);
  const bytes = async (name: string) => (await fetch(`${CONTENT}tokenizer/${name}`)).arrayBuffer();
  return workerChunker(
    () => new Worker(`${CONTENT}chunk-worker.js`),
    async () => [await bytes("tokenizer.json"), await bytes("tokenizer_config.json")],
  );
}
