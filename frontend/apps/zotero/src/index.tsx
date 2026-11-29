// Entry of content/panel.js. bootstrap.js loads it into each Zotero main window, and the JüNA
// window loads it too; either way it becomes the global `JuenaZoteroPanel`.
//
// Main window: render/unmount for the item pane section, ask (the reader's "Ask JüNA"),
// openWindow, indexCollection, indexMark (the item list column).
// JüNA window: mountWindow/unmountWindow, and navigateWindow/askInWindow for the main window.

import { createRoot, type Root } from "react-dom/client";
import chatCss from "@juena-zotero/chat/chat.css";
import libraryCss from "@juena-zotero/chat/library.css";
import katexCss from "katex-css";
import { ChatWindow, type WindowControl } from "./ChatWindow.tsx";
import { markFor, refreshMarks, startMarks, stopMarks } from "./marks.ts";
import panelCss from "./panel.css";
import { Panel } from "./Panel.tsx";
import { selectionPrompt } from "@juena-zotero/chat";
import { engineClient } from "./engineClient.ts";
import { askInTab, translateLanguage } from "./store.ts";
import {
  asPaper,
  chatWindow,
  openChatWindow,
  paperOf,
  revealPane,
  zotero,
  type WindowArgs,
  type ZItem,
} from "./zotero.ts";

const STYLE_ID = "juena-zotero-style";
const HTML_NS = "http://www.w3.org/1999/xhtml";

let paneID: string | null = null;
const roots = new Map<Element, Root>();

/** Main window: remember the section's pane ID and start the item list's index marks. */
export function init(options: { paneID: string | null }): void {
  paneID = options.paneID;
  startMarks();
}

function ensureStyle(doc: Document): void {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElementNS(HTML_NS, "style");
  style.id = STYLE_ID;
  style.textContent = `${katexCss}\n${chatCss}\n${libraryCss}\n${panelCss}`;
  doc.documentElement.appendChild(style);
}

/** The reader tab this section sits in, or "library" for the library's item pane. */
function tabOf(body: Element): string {
  const details = body.closest("item-details") as HTMLElement | null;
  return details?.dataset.tabId || "library";
}

/** Render (or re-render with a new item) the chat in one item pane section. */
export function render(body: Element, props: { item: ZItem | null; tabType: string }): void {
  const mount = body.querySelector(".jz-mount") ?? body;
  ensureStyle(mount.ownerDocument);
  let root = roots.get(mount);
  if (!root) {
    root = createRoot(mount);
    roots.set(mount, root);
  }
  root.render(<Panel tabID={tabOf(body)} tabType={props.tabType} item={props.item} />);
}

export function unmount(body: Element): void {
  const mount = body.querySelector(".jz-mount") ?? body;
  roots.get(mount)?.unmount();
  roots.delete(mount);
}

/** Unmount everything in this window and remove the styles (plugin disabled or window closing). */
export function destroy(): void {
  for (const root of roots.values()) root.unmount();
  roots.clear();
  stopMarks();
  windowRoot?.unmount();
  windowRoot = null;
  document.getElementById(STYLE_ID)?.remove();
}

export type SelectionAction = "ask" | "explain" | "define" | "translate";

/**
 * The reader's selection buttons: "Ask JüNA" quotes the selection; Explain, Define and Translate
 * also send it. To the JüNA window when it is open, else to that tab's side pane.
 */
export function ask({ tabID, text, action = "ask" }: { tabID: string; text: string; action?: SelectionAction }): void {
  const prompt = action === "ask" ? undefined : selectionPrompt(action, translateLanguage());
  const win = chatWindow();
  if (win && win !== (window as unknown) && win.JuenaZoteroPanel?.askInWindow) {
    const Z = zotero();
    const reader = Z.Reader.getByTabID(tabID);
    const paper = asPaper(paperOf(reader ? Z.Items.get(reader.itemID) || null : null));
    win.JuenaZoteroPanel.askInWindow({ itemKey: paper?.key ?? null, text, prompt });
    win.focus();
    return;
  }
  revealPane(tabID, paneID);
  askInTab(tabID, { text, prompt });
}

export function openWindow(args: WindowArgs): void {
  openChatWindow(args);
}

/** A collection's "Index with JüNA": start the job, then show it. */
export async function indexCollection(collectionKey: string): Promise<void> {
  try {
    await engineClient(window).startIndex({ collection_key: collectionKey });
    refreshMarks();
  } catch (e) {
    zotero().logError(e);
  }
  openChatWindow({ tab: "indexing", collectionKey });
}

export function indexMark(item: ZItem): string {
  try {
    return markFor(item);
  } catch {
    return "";
  }
}

// ------------------------------------------------------------ the JüNA window

let windowRoot: Root | null = null;
let control: WindowControl | null = null;

const setControl = (c: WindowControl) => {
  control = c;
};

export function mountWindow(container: Element, args: WindowArgs | undefined): void {
  ensureStyle(container.ownerDocument);
  windowRoot = createRoot(container);
  windowRoot.render(<ChatWindow initial={args ?? { tab: "paper" }} control={setControl} />);
}

export function unmountWindow(): void {
  windowRoot?.unmount();
  windowRoot = null;
  control = null;
}

export function navigateWindow(args: WindowArgs): void {
  control?.navigate(args);
}

export function askInWindow(request: { itemKey: string | null; text: string; prompt?: string }): void {
  control?.ask(request);
}
