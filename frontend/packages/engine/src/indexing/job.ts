// The index job (src/juena_for_zotero/indexing/job.py): one at a time, and papers asked for while
// it runs go next. Single-threaded here, so what Python did under a lock is simply synchronous.

import type { ItemData } from "../library/metadata.ts";
import { type Library, type PdfTarget, targetSourceId } from "../library/library.ts";
import { type Indexer, PdfSkipped, storedRevisions } from "./indexer.ts";
import type { IndexState } from "./state.ts";

export class IndexJobRunning extends Error {
  constructor() {
    super("An index job is already running");
    this.name = "IndexJobRunning";
  }
}

/** Progress of the index job, as the panel shows it. */
export interface IndexStatus {
  state: "idle" | "running" | "done" | "failed";
  /** ISO time, for the elapsed time and an estimate of what is left. */
  started_at: string | null;
  target: "collection" | "library" | "items" | null;
  collection_key: string | null;
  /** Item keys asked for by key. */
  requested_items: string[];
  done: number;
  total: number;
  indexed: number;
  unchanged: number;
  current: string | null;
  errors: { title: string; error: string }[];
  /** Longer than the page limit, so left out on purpose. */
  skipped: { item_key: string; title: string | null; pages: number }[];
}

const idle = (): IndexStatus => ({
  state: "idle", started_at: null, target: null, collection_key: null, requested_items: [],
  done: 0, total: 0, indexed: 0, unchanged: 0, current: null, errors: [], skipped: [],
});

export type ProgressHook = (status: IndexStatus, target: PdfTarget, outcome: string) => void;

/** The PDFs of these items, else of a collection's top-level items, else of the whole library. */
export async function selectTargets(library: Library, collectionKey: string | null = null, itemKeys: string[] = []): Promise<PdfTarget[]> {
  if (itemKeys.length) {
    const items: ItemData[] = [];
    for (const key of itemKeys) items.push(await library.item(key));
    return library.pdfTargets(items);
  }
  return library.pdfTargets(await library.topItems({ collectionKey }));
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export class IndexJob {
  readonly status: IndexStatus = idle();
  maxPages: number;
  private readonly library: Library;
  readonly indexer: Indexer;
  private readonly state: IndexState | null;
  private readonly onProgress: ProgressHook | null;
  private queue: PdfTarget[] = [];
  /** Item keys indexed whatever their length. */
  private forced = new Set<string>();

  constructor(library: Library, indexer: Indexer, { maxPages = 0, state = null, onProgress = null }: { maxPages?: number; state?: IndexState | null; onProgress?: ProgressHook | null } = {}) {
    this.library = library;
    this.indexer = indexer;
    this.maxPages = maxPages;
    this.state = state;
    this.onProgress = onProgress;
  }

  get running(): boolean {
    return this.status.state === "running";
  }

  /** Claim the job for a new run. Throws IndexJobRunning if one is running. */
  begin(collectionKey: string | null = null, itemKeys: string[] = [], force = false): void {
    if (this.running) throw new IndexJobRunning();
    // Reset in place: callers hold this object.
    Object.assign(this.status, idle(), {
      state: "running",
      started_at: new Date().toISOString().replace(/\.\d+Z$/, "+00:00"),
      target: itemKeys.length ? "items" : collectionKey ? "collection" : "library",
      collection_key: collectionKey,
      requested_items: [...itemKeys],
    });
    this.queue = [];
    this.forced = new Set(force ? itemKeys : []);
  }

  /** Put these PDFs next in the running job. False when no job is running. */
  addFirst(targets: PdfTarget[], itemKeys: string[], force = false): boolean {
    if (!this.running) return false;
    if (force) for (const key of itemKeys) this.forced.add(key);
    this.queue.unshift(...targets);
    this.status.total += targets.length;
    for (const key of itemKeys) if (!this.status.requested_items.includes(key)) this.status.requested_items.push(key);
    return true;
  }

  /** Index the PDFs in scope, plus any added meanwhile. Call `begin` first. */
  async run(collectionKey: string | null = null, itemKeys: string[] = [], signal?: AbortSignal): Promise<IndexStatus> {
    const status = this.status;
    try {
      const revisions = await storedRevisions(this.indexer.store);
      // PDFs already stored first: re-checking them is quick, so the progress count catches up
      // with what is indexed within seconds.
      const targets = await selectTargets(this.library, collectionKey, itemKeys);
      const stored = (t: PdfTarget) => (revisions.has(targetSourceId(t)) ? 0 : 1);
      targets.sort((a, b) => stored(a) - stored(b));
      this.queue.push(...targets);
      status.total += targets.length;
      for (let target = this.next(); target; target = this.next()) {
        signal?.throwIfAborted();
        await this.indexOne(target, revisions, signal);
      }
    } catch (error) {
      this.queue = [];
      status.errors.push({ title: "index job", error: signal?.aborted ? "stopped" : message(error) });
      status.current = null;
      status.state = "failed";
    } finally {
      this.indexer.release();
    }
    return status;
  }

  /** The next PDF; when there is none, the job is done (with no await between the two). */
  private next(): PdfTarget | null {
    const target = this.queue.shift();
    if (target) return target;
    this.status.current = null;
    this.status.state = "done";
    return null;
  }

  private async indexOne(target: PdfTarget, revisions: Map<string, string>, signal?: AbortSignal): Promise<void> {
    const status = this.status;
    const title = (typeof target.item.title === "string" && target.item.title) || target.attachmentKey;
    status.current = title;
    const requested = status.requested_items.includes(target.item.key);
    const maxPages = this.forced.has(target.item.key) ? 0 : this.maxPages;
    let outcome: string;
    try {
      const count = await this.indexer.index(target, revisions, { maxPages, priority: requested, signal });
      if (count === null) {
        status.unchanged++;
        outcome = "unchanged";
      } else {
        status.indexed++;
        outcome = `${count} chunks`;
      }
      // Indexed after all ("Index anyway" during this run): no longer skipped.
      status.skipped = status.skipped.filter((s) => s.item_key !== target.item.key);
      await this.state?.indexed(target.attachmentKey, target.item.key);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof PdfSkipped) {
        status.skipped.push({ item_key: target.item.key, title, pages: error.pages });
        await this.state?.skip(target.item.key, target.attachmentKey, title, error.pages);
        outcome = `skipped: ${error.message}`;
      } else {
        // One bad PDF must not stop the rest.
        status.errors.push({ title, error: message(error) });
        outcome = `failed: ${message(error)}`;
      }
    }
    status.done++;
    this.onProgress?.(status, target, outcome);
  }
}
