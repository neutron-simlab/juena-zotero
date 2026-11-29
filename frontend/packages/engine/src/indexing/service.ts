// What the panel asks of indexing (src/juena_for_zotero/api/indexing.py): start a job, its status,
// and each item's index state.

import type { Library } from "../library/library.ts";
import type { Work } from "../work.ts";
import { storedRevisions } from "./indexer.ts";
import { type IndexJob, type IndexStatus, selectTargets } from "./job.ts";
import type { IndexState, ItemIndexState } from "./state.ts";

export interface IndexRequest {
  collection_key?: string | null;
  item_keys?: string[] | null;
  /** Index these items whatever their length ("Index anyway"). */
  force?: boolean;
}

export class IndexService {
  private readonly job: IndexJob;
  private readonly library: Library;
  private readonly state: IndexState;
  private readonly work: Work;

  constructor(job: IndexJob, library: Library, state: IndexState, work: Work) {
    this.job = job;
    this.library = library;
    this.state = state;
    this.work = work;
  }

  /**
   * Start a job; it runs in the background. Papers asked for by key while one runs are done next
   * within it. Throws IndexJobRunning for a collection or the library while a job runs.
   */
  async start({ collection_key = null, item_keys = null, force = false }: IndexRequest): Promise<IndexStatus> {
    const items = item_keys ?? [];
    if (items.length && this.job.running) {
      const targets = await selectTargets(this.library, null, items);
      if (this.job.addFirst(targets, items, force)) return structuredClone(this.job.status);
      // The job finished meanwhile: start a new one below.
    }
    this.job.begin(collection_key, items, force);
    void this.work.start("index", (signal) => this.job.run(collection_key, items, signal)).catch((error) => {
      // Not started (the engine is closing): the claimed job must not look as if it still runs.
      if (this.job.running) {
        this.job.status.state = "failed";
        this.job.status.errors.push({ title: "index job", error: error instanceof Error ? error.message : String(error) });
      }
    });
    return structuredClone(this.job.status);
  }

  status(): IndexStatus {
    return structuredClone(this.job.status);
  }

  /** Item key → indexed, or skipped with its page count; items not listed are not indexed. */
  async items(): Promise<Record<string, ItemIndexState>> {
    const indexed = new Set([...(await storedRevisions(this.job.indexer.store)).keys()].map((id) => id.replace(/^zotero:/, "")));
    // PDFs whose item is not known yet: ask Zotero once.
    const known = await this.state.knownAttachments();
    const learned = new Map<string, string>();
    for (const attachment of indexed) {
      if (known.has(attachment)) continue;
      try {
        const data = await this.library.item(attachment);
        learned.set(attachment, (typeof data.parentItem === "string" && data.parentItem) || attachment);
      } catch {
        // Gone from the library: nothing to show it on.
      }
    }
    await this.state.learnParents(learned);
    return this.state.items(indexed);
  }
}
