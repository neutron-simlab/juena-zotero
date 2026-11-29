// The "JüNA" column in Zotero's item list: a cache of the engine's per-item index state, kept fresh
// by polling (often while a job runs), and the mark each row shows.

import type { ItemIndexState } from "@juena-zotero/client";
import { engineClient } from "./engineClient.ts";
import { indexMark, sameState } from "./logic.ts";
import { zotero, type ZItem } from "./zotero.ts";

const IDLE_MS = 60_000;
const RUNNING_MS = 5_000;

let state: Record<string, ItemIndexState> = {};
let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let client: ReturnType<typeof engineClient> | null = null;

async function tick(): Promise<void> {
  client ??= engineClient(window);
  let delay = IDLE_MS;
  try {
    const status = await client.getIndexStatus();
    if (status.state === "running") delay = RUNNING_MS;
    const next = (await client.getIndexState()).items ?? {};
    if (!sameState(state, next)) {
      state = next;
      zotero().ItemTreeManager?.refreshColumns();
    }
  } catch {
    // engine starting or not set up: keep the last marks
  }
  if (running) timer = setTimeout(() => void tick(), delay);
}

export function startMarks(): void {
  if (running) return;
  running = true;
  void tick();
}

export function stopMarks(): void {
  running = false;
  clearTimeout(timer);
}

/** Ask again now, e.g. after starting a job. */
export function refreshMarks(): void {
  if (!running) return;
  clearTimeout(timer);
  void tick();
}

/** The mark of one row: top-level items only. */
export function markFor(item: ZItem): string {
  if (item.isTopLevelItem && !item.isTopLevelItem()) return "";
  const Z = zotero();
  const hasPdf =
    item.isPDFAttachment() ||
    (item.getAttachments?.() ?? []).some((id) => {
      const attachment = Z.Items.get(id);
      return !!attachment && attachment.isPDFAttachment();
    });
  return indexMark(state[item.key], hasPdf);
}
