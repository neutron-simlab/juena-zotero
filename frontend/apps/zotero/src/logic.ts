// Pure helpers of the plugin: what the index column shows. No Zotero or React, so `node --test` loads them.

import type { ItemIndexState } from "@juena-zotero/client";

/** The JüNA column's mark: ● indexed, ⏭ skipped (too long), ○ has a PDF but not indexed, "" otherwise. */
export function indexMark(state: ItemIndexState | undefined, hasPdf: boolean): string {
  if (state?.state === "indexed") return "●";
  if (state?.state === "skipped") return "⏭";
  return hasPdf ? "○" : "";
}

/** Whether two index-state snapshots differ (so the item list needs redrawing). */
export function sameState(a: Record<string, ItemIndexState>, b: Record<string, ItemIndexState>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => b[k] && b[k].state === a[k].state);
}

/** The short label of a running job, for the panel's progress pill. */
export function pillText(done: number, total: number): string {
  return total > 0 ? `Indexing ${done}/${total}` : "Indexing…";
}
