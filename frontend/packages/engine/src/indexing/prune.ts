// What the index keeps of a PDF goes when the PDF leaves Zotero for good: its chunks and vectors,
// its document.md folders, and its index records. A PDF in the trash keeps all of it (the tools
// hide it), so restoring it needs no re-indexing.

import type { SqliteStore } from "@juena-zotero/rag";
import { ItemNotFoundError, type Library } from "../library/library.ts";
import type { DocumentFiles } from "./documents.ts";
import type { IndexState } from "./state.ts";

export interface PruneDeps {
  library: Library;
  store: SqliteStore;
  files: DocumentFiles;
  state: IndexState;
}

/**
 * At most this share of the index may go in one sweep. More than that missing at once is far more
 * likely Zotero answering wrongly (still starting, a library not loaded) than the user deleting it,
 * and an index is slow to rebuild; deletions Zotero reports one by one are removed regardless.
 */
export const MAX_SWEEP_SHARE = 0.25;

async function inLibrary(library: Library, key: string): Promise<boolean> {
  try {
    await library.item(key);
    return true;
  } catch (error) {
    if (error instanceof ItemNotFoundError) return false;
    throw error;
  }
}

/** Remove one PDF's index data (its attachment key); true when there was any. */
export async function forgetPdf({ store, files, state }: Omit<PruneDeps, "library">, attachmentKey: string): Promise<boolean> {
  const sourceId = `zotero:${attachmentKey}`;
  const existed = await store.delete_source(sourceId);
  await files.keepOnly(sourceId, null);
  await state.forget(attachmentKey);
  return existed;
}

/**
 * Remove the index data of PDFs Zotero no longer has. `keys`: the attachments Zotero reported
 * deleted; without them, every indexed PDF is checked (a sweep, e.g. after deletions made while
 * the plugin was off), and nothing is removed if more than MAX_SWEEP_SHARE seems gone.
 */
export async function pruneDeleted(deps: PruneDeps, keys?: string[]): Promise<{ removed: string[]; refused?: string }> {
  const indexed = (await deps.store.list_sources()).map((s) => s.source_id.replace(/^zotero:/, ""));
  const candidates = keys ? keys.filter((k) => indexed.includes(k)) : indexed;
  const gone: string[] = [];
  for (const key of candidates) if (!(await inLibrary(deps.library, key))) gone.push(key);
  if (!keys && gone.length > Math.max(1, indexed.length * MAX_SWEEP_SHARE)) {
    return { removed: [], refused: `${gone.length} of ${indexed.length} indexed PDFs seem gone; left alone in case Zotero answered wrongly` };
  }
  for (const key of gone) await forgetPdf(deps, key);
  return { removed: gone };
}
