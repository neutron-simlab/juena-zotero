// State shared by every chat in a window: the composer's saved choices (Zotero prefs), and
// "Ask JüNA" requests waiting for their panel.

import type { PrefStore } from "@juena-zotero/chat";
import { zotero } from "./zotero.ts";

const PREFIX = "extensions.juena-zotero.";

/** Level, model and web choices, kept in Zotero's prefs (extensions.juena-zotero.*). */
export const zoteroPrefs: PrefStore = {
  get(key) {
    const value = zotero().Prefs.get(PREFIX + key, true);
    return value === undefined || value === null || value === "" ? null : String(value);
  },
  set(key, value) {
    zotero().Prefs.set(PREFIX + key, value, true);
  },
};

/** The language the reader's Translate button translates into. */
export function translateLanguage(): string {
  return zoteroPrefs.get("translateTo") ?? "English";
}

// ------------------------------------------------------------ "Ask JüNA" from the reader

/** A selection from the reader; with `prompt` (Explain, Define, Translate) it is sent right away. */
export interface AskRequest {
  text: string;
  prompt?: string;
}

type AskListener = (request: AskRequest) => void;
const listeners = new Map<string, AskListener>();
const pending = new Map<string, AskRequest>();

/** Deliver a selection to the panel of this reader tab, or keep it until that panel mounts. */
export function askInTab(tabID: string, request: AskRequest): void {
  const listener = listeners.get(tabID);
  if (listener) listener(request);
  else pending.set(tabID, request);
}

/** Listen for selections sent to this tab; returns the unsubscribe function. */
export function onAsk(tabID: string, listener: AskListener): () => void {
  listeners.set(tabID, listener);
  const waiting = pending.get(tabID);
  if (waiting !== undefined) {
    pending.delete(tabID);
    listener(waiting);
  }
  return () => {
    if (listeners.get(tabID) === listener) listeners.delete(tabID);
  };
}
