// What chunks a paper's blocks for the indexer: in a worker inside Zotero, in-process in tests.

import { type SdtChunk, chunkBlocks } from "./chunker.ts";
import type { FromWorker, ToWorker } from "./chunkWorker.ts";
import type { SdtNode } from "./sdt.ts";
import type { TokenCounter } from "./tokenizer.ts";

export interface BlockChunker {
  chunk(blocks: SdtNode[], signal?: AbortSignal): Promise<SdtChunk[]>;
  /** Let go of the tokenizer (tens of MB) until the next paper needs it. */
  release(): void;
}

/** On the calling thread, with a tokenizer loaded when first needed. */
export function inProcessChunker(loadCounter: () => Promise<TokenCounter>): BlockChunker {
  let counter: Promise<TokenCounter> | null = null;
  return {
    async chunk(blocks) {
      counter ??= loadCounter();
      return chunkBlocks(blocks, await counter);
    },
    release() {
      counter = null;
    },
  };
}

interface WorkerLike {
  postMessage(message: ToWorker, transfer?: Transferable[]): void;
  onmessage: ((event: { data: FromWorker }) => void) | null;
  onerror: ((event: { message?: string }) => void) | null;
  terminate(): void;
}

/**
 * In a worker started when first needed and stopped by release(). `tokenizerFiles` gives the
 * tokenizer's tokenizer.json and tokenizer_config.json as bytes.
 */
export function workerChunker(startWorker: () => WorkerLike, tokenizerFiles: () => Promise<[ArrayBuffer, ArrayBuffer]>): BlockChunker {
  let worker: Promise<WorkerLike> | null = null;
  let nextId = 0;
  const pending = new Map<number, { resolve: (chunks: SdtChunk[]) => void; reject: (error: Error) => void }>();
  const failAll = (error: Error) => {
    for (const p of pending.values()) p.reject(error);
    pending.clear();
  };
  const start = async () => {
    const [tokenizer, config] = await tokenizerFiles();
    const w = startWorker();
    w.onmessage = ({ data }) => {
      const p = pending.get(data.id);
      if (!p) return;
      pending.delete(data.id);
      if ("error" in data) p.reject(new Error(data.error));
      else p.resolve(data.chunks);
    };
    w.onerror = (event) => failAll(new Error(`the chunk worker failed: ${event.message ?? "unknown error"}`));
    w.postMessage({ type: "tokenizer", tokenizer, config }, [tokenizer, config]);
    return w;
  };
  return {
    async chunk(blocks, signal) {
      worker ??= start();
      const w = await worker;
      signal?.throwIfAborted();
      const id = nextId++;
      return new Promise<SdtChunk[]>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        signal?.addEventListener("abort", () => pending.delete(id) && reject(signal.reason), { once: true });
        w.postMessage({ type: "chunk", id, blocks });
      });
    },
    release() {
      const w = worker;
      worker = null;
      failAll(new Error("the chunk worker was stopped"));
      void w?.then((x) => x.terminate(), () => {});
    },
  };
}
