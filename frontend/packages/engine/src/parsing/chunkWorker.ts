// The chunk worker: tokenizing and chunking off Zotero's thread (measured on it: 230 ms to load the
// tokenizer, 80 to 330 ms to chunk a paper, 1.5 s for a 456-page book). The engine sends the
// tokenizer's files once (as bytes, which it fetched without blocking), then one message per paper.

import { chunkBlocks } from "./chunker.ts";
import type { SdtNode } from "./sdt.ts";
import { type TokenCounter, tokenCounter } from "./tokenizer.ts";

export type ToWorker =
  | { type: "tokenizer"; tokenizer: ArrayBuffer; config: ArrayBuffer }
  | { type: "chunk"; id: number; blocks: SdtNode[] };

export type FromWorker = { id: number; chunks: ReturnType<typeof chunkBlocks> } | { id: number; error: string };

declare const self: { onmessage: ((event: { data: ToWorker }) => void) | null; postMessage(message: FromWorker): void };

let counter: TokenCounter | null = null;
const decode = (bytes: ArrayBuffer) => JSON.parse(new TextDecoder().decode(bytes));

self.onmessage = ({ data }) => {
  if (data.type === "tokenizer") {
    counter = tokenCounter(decode(data.tokenizer), decode(data.config));
    return;
  }
  try {
    if (!counter) throw new Error("the chunk worker has no tokenizer yet");
    self.postMessage({ id: data.id, chunks: chunkBlocks(data.blocks, counter) });
  } catch (error) {
    self.postMessage({ id: data.id, error: error instanceof Error ? error.message : String(error) });
  }
};
