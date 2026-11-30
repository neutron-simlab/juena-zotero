// Typed access to the Zotero objects the plugin uses. The bundle runs in Zotero's main window
// (the item pane) and in the JüNA window; both have `Zotero`. Panes, tabs and the reader live in
// the main window, so everything about them goes through `mainWindow()`.

import type { Citation } from "@juena-zotero/chat";
import type { Passage } from "@juena-zotero/client";

export interface ZItem {
  id: number;
  key: string;
  parentItem?: ZItem | false | null;
  isRegularItem(): boolean;
  isAttachment(): boolean;
  isPDFAttachment(): boolean;
  isTopLevelItem?(): boolean;
  getDisplayTitle(): string;
  getAttachments?(): number[];
  getAttachmentLastPageIndex?(): unknown;
  getAnnotations?(): { annotationType: string; annotationPosition: string }[];
}

/** Where the reader should go: a page, or a box on a page (which it highlights briefly). */
export type ReaderLocation =
  | { pageIndex: number }
  | { position: { pageIndex: number; rects: [number, number, number, number][] } };

interface ZNote {
  id: number;
  libraryID: number;
  parentID: number | false | null;
  setNote(html: string): void;
  addToCollection(collectionID: number): void;
  saveTx(): Promise<unknown>;
}

interface Observer {
  notify: (event: string, type: string, ids: unknown[], extra: Record<string, unknown>) => void;
}

interface ZoteroGlobal {
  Items: {
    get(id: number): ZItem | false | null;
    get(ids: number[]): ZItem[];
    getByLibraryAndKey(libraryID: number, key: string): ZItem | false | null;
  };
  Libraries: { userLibraryID: number };
  Item: new (type: string) => ZNote;
  Collections: { getByLibraryAndKey(libraryID: number, key: string): { id: number } | false | null };
  Reader: {
    open(itemID: number, location?: ReaderLocation): Promise<unknown>;
    getByTabID(tabID: string): { itemID: number; tabID: string } | undefined;
  };
  Prefs: {
    get(name: string, global?: boolean): unknown;
    set(name: string, value: unknown, global?: boolean): void;
  };
  Notifier: {
    registerObserver(observer: Observer, types: string[], id?: string): string;
    unregisterObserver(id: string): void;
  };
  ItemTreeManager?: { refreshColumns(): void };
  Annotations: { saveFromJSON(attachment: ZItem, json: Record<string, unknown>): Promise<unknown> };
  DataObjectUtilities: { generateKey(): string };
  Utilities: { Internal: { openPreferences(paneID: string): unknown; copyTextToClipboard(text: string): void } };
  File: { putContentsAsync(path: string, data: string): Promise<unknown> };
  getMainWindow(): Window | null;
  launchURL(url: string): void;
  logError(err: unknown): void;
  debug(message: string): void;
}

interface MainWindow extends Window {
  Zotero: ZoteroGlobal;
  ZoteroPane?: {
    getSelectedCollections(): { key: string; name: string }[];
    getSelectedItems(): ZItem[];
    selectItem(itemID: number): Promise<unknown>;
  };
  ZoteroContextPane?: { collapsed: boolean; togglePane(): void };
  Zotero_Tabs?: { selectedID: string; selectedType: string; select(id: string): void };
}

interface ServicesGlobal {
  wm: { getMostRecentWindow(type: string): (Window & { JuenaZoteroPanel?: PanelApi }) | null };
}

/** What a JüNA window's bundle offers other windows. */
export interface PanelApi {
  navigateWindow?: (args: WindowArgs) => void;
  askInWindow?: (request: { itemKey: string | null; text: string; prompt?: string }) => void;
}

declare const Services: ServicesGlobal;
declare const ChromeUtils: { importESModule(url: string): Record<string, unknown> };

export const zotero = () => (window as unknown as { Zotero: ZoteroGlobal }).Zotero;

/** Zotero's main window; this window when it is the main one. */
export function mainWindow(): MainWindow {
  return ((zotero().getMainWindow?.() as MainWindow | null) ?? (window as unknown as MainWindow)) as MainWindow;
}

export interface Paper {
  key: string;
  title: string;
}

/** The item a paper chat is about: the regular item, or a standalone PDF itself. */
export function paperOf(item: ZItem | null | undefined): ZItem | null {
  if (!item) return null;
  if (item.isRegularItem()) return item;
  if (item.isAttachment()) return item.parentItem || (item.isPDFAttachment() ? item : null);
  return null; // notes and annotations
}

export const asPaper = (item: ZItem | null): Paper | null => (item ? { key: item.key, title: item.getDisplayTitle() } : null);

/**
 * The collection selected in Zotero's left pane, if exactly one is. Zotero 10 can select several;
 * then there is no single collection to chat about, and the chat covers the library.
 */
export function selectedCollection(): { key: string; name: string } | null {
  const selected = mainWindow().ZoteroPane?.getSelectedCollections() ?? [];
  return selected.length === 1 ? { key: selected[0].key, name: selected[0].name } : null;
}

/** The paper in front: the active reader tab's, else the first selected item in the library. */
export function activePaper(): { paper: Paper; tabID: string | null } | null {
  const main = mainWindow();
  const tabs = main.Zotero_Tabs;
  const Z = zotero();
  if (tabs && tabs.selectedType.startsWith("reader")) {
    const reader = Z.Reader.getByTabID(tabs.selectedID);
    const attachment = reader ? Z.Items.get(reader.itemID) : null;
    const paper = asPaper(paperOf(attachment || null));
    return paper ? { paper, tabID: tabs.selectedID } : null;
  }
  const selected = main.ZoteroPane?.getSelectedItems()?.[0] ?? null;
  const paper = asPaper(paperOf(selected));
  return paper ? { paper, tabID: null } : null;
}

/** The page (1-based) the reader in this tab shows, for PDFs. */
export function currentPage(tabID: string | null): number | null {
  if (!tabID) return null;
  const Z = zotero();
  const reader = Z.Reader.getByTabID(tabID);
  if (!reader) return null;
  const attachment = Z.Items.get(reader.itemID);
  const index = attachment ? attachment.getAttachmentLastPageIndex?.() : null;
  return typeof index === "number" && Number.isInteger(index) ? index + 1 : null;
}

/**
 * Open the cited PDF in a reader tab of the main window: at the cited passage, highlighted, when the
 * citation names one and the index knows its boxes; else at the cited page. False when the PDF is
 * not in this library.
 */
export async function openCitation(
  citation: Citation,
  loadPassage?: (attachmentKey: string, chunk: number, revision?: string | null) => Promise<Passage>,
): Promise<boolean> {
  const Z = zotero();
  const attachment = Z.Items.getByLibraryAndKey(Z.Libraries.userLibraryID, citation.attachmentKey);
  if (!attachment) return false;
  let location: ReaderLocation | undefined = citation.page ? { pageIndex: citation.page - 1 } : undefined;
  if (citation.chunk !== null && loadPassage) {
    try {
      const passage = await loadPassage(citation.attachmentKey, citation.chunk, citation.revision);
      if (passage.page && passage.rects.length) {
        location = { position: { pageIndex: passage.page - 1, rects: passage.rects } };
      }
    } catch {
      // The page is good enough (also when the paper was re-indexed since: no highlight then).
    }
  }
  try {
    await Z.Reader.open(attachment.id, location);
    if (mainWindow() !== (window as unknown)) mainWindow().focus();
  } catch (e) {
    Z.logError(e);
  }
  return true;
}

/** The tag on highlights JüNA adds, so they can be found (and removed) together. */
export const HIGHLIGHT_TAG = "JüNA";

/**
 * Add cited passages to their PDFs as yellow highlight annotations tagged "JüNA", then open the
 * first one. A passage already highlighted at the same place is not added twice.
 */
export async function highlightPassages(
  citations: Citation[],
  loadPassage: (attachmentKey: string, chunk: number, revision?: string | null) => Promise<Passage>,
): Promise<{ created: number; existing: number; missing: number; changed: number }> {
  const Z = zotero();
  let created = 0;
  let existing = 0;
  let missing = 0;
  let changed = 0;
  let first: { id: number; location: ReaderLocation } | null = null;
  for (const citation of citations) {
    const attachment = Z.Items.getByLibraryAndKey(Z.Libraries.userLibraryID, citation.attachmentKey);
    let passage: Passage | null = null;
    if (attachment && citation.chunk !== null) {
      try {
        passage = await loadPassage(citation.attachmentKey, citation.chunk, citation.revision);
      } catch (error) {
        // Re-indexed since the answer: the passage may be other evidence now, so no highlight.
        if ((error as { status?: number } | null)?.status === 409) {
          changed += 1;
          continue;
        }
        passage = null;
      }
    }
    if (!attachment || !passage?.page || !passage.rects.length) {
      missing += 1;
      continue;
    }
    const position = { pageIndex: passage.page - 1, rects: passage.rects };
    const stored = JSON.stringify(position);
    const already = (attachment.getAnnotations?.() ?? []).some(
      (a) => a.annotationType === "highlight" && a.annotationPosition === stored,
    );
    if (already) {
      existing += 1;
    } else {
      await Z.Annotations.saveFromJSON(attachment, {
        key: Z.DataObjectUtilities.generateKey(),
        type: "highlight",
        text: passage.quote || passage.text,
        comment: "",
        color: "#ffd400",
        pageLabel: String(passage.page),
        sortIndex: passage.sort_index ?? `${String(passage.page - 1).padStart(5, "0")}|000000|00000`,
        position,
        tags: [{ name: HIGHLIGHT_TAG }],
      });
      created += 1;
    }
    first ??= { id: attachment.id, location: { position } };
  }
  if (first) {
    try {
      await Z.Reader.open(first.id, first.location);
      if (mainWindow() !== (window as unknown)) mainWindow().focus();
    } catch (e) {
      Z.logError(e);
    }
  }
  return { created, existing, missing, changed };
}

/** Show an item in the library (the related-papers list). False when it is not in this library. */
export async function selectItem(itemKey: string): Promise<boolean> {
  const Z = zotero();
  const item = Z.Items.getByLibraryAndKey(Z.Libraries.userLibraryID, itemKey);
  if (!item) return false;
  const main = mainWindow();
  main.Zotero_Tabs?.select("zotero-pane");
  await main.ZoteroPane?.selectItem(item.id);
  main.focus();
  return true;
}

/**
 * Save HTML as a Zotero note: a child note of the paper when there is one (a regular item), else a
 * standalone note, in the collection when one is given.
 */
export async function saveNote(html: string, target: { parentKey?: string | null; collectionKey?: string | null }): Promise<void> {
  const Z = zotero();
  const libraryID = Z.Libraries.userLibraryID;
  const note = new Z.Item("note");
  note.libraryID = libraryID;
  const parent = target.parentKey ? Z.Items.getByLibraryAndKey(libraryID, target.parentKey) : null;
  if (parent && parent.isRegularItem()) {
    note.parentID = parent.id;
  } else if (target.collectionKey) {
    const collection = Z.Collections.getByLibraryAndKey(libraryID, target.collectionKey);
    if (collection) note.addToCollection(collection.id);
  }
  note.setNote(html);
  await note.saveTx();
}

/** Open a web link in the system browser; anything else is ignored. */
export function openExternal(href: string): void {
  if (/^https?:\/\//i.test(href)) zotero().launchURL(href);
}

/** Make the reader's side pane visible and scroll it to the chat section. */
export function revealPane(tabID: string, paneID: string | null): void {
  const main = mainWindow();
  if (main.ZoteroContextPane?.collapsed) main.ZoteroContextPane.togglePane();
  const details = main.document.getElementById(`${tabID}-context`) as
    | (HTMLElement & { scrollToPane?: (id: string) => unknown })
    | null;
  if (paneID) void details?.scrollToPane?.(paneID);
}

export const PREF_PANE_ID = "juena-zotero-prefs";

export function openSettings(): void {
  zotero().Utilities.Internal.openPreferences(PREF_PANE_ID);
}

// ------------------------------------------------------------ the JüNA window

export type WindowTab = "paper" | "library" | "indexing";

export interface WindowArgs {
  tab: WindowTab;
  /** For the paper tab: the paper to start on (otherwise the one in front). */
  itemKey?: string | null;
  /** A chat to open. */
  threadId?: string | null;
  /** For the library and indexing tabs: the collection to select. */
  collectionKey?: string | null;
}

export const WINDOW_URL = "chrome://juena-zotero/content/chat.xhtml";
export const WINDOW_TYPE = "juena:chat";

export function chatWindow(): (Window & { JuenaZoteroPanel?: PanelApi }) | null {
  try {
    return Services.wm.getMostRecentWindow(WINDOW_TYPE);
  } catch {
    return null;
  }
}

/** Open the JüNA window on a tab, or bring the open one forward and switch it. */
export function openChatWindow(args: WindowArgs): void {
  const existing = chatWindow();
  if (existing) {
    existing.JuenaZoteroPanel?.navigateWindow?.(args);
    existing.focus();
    return;
  }
  (mainWindow() as unknown as { openDialog: (...a: unknown[]) => Window }).openDialog(
    WINDOW_URL,
    "juena-chat",
    "chrome,resizable,centerscreen,dialog=no",
    args,
  );
}

// ------------------------------------------------------------ export

export async function copyText(text: string): Promise<void> {
  zotero().Utilities.Internal.copyTextToClipboard(text);
}

/** Ask where to save, then write the file. Nothing happens when the user cancels. */
export async function saveText(filename: string, text: string): Promise<void> {
  const { FilePicker } = ChromeUtils.importESModule("chrome://zotero/content/modules/filePicker.mjs") as {
    FilePicker: new () => {
      init(win: Window, title: string, mode: number): void;
      appendFilter(title: string, filter: string): void;
      defaultString: string;
      show(): Promise<number>;
      file: string;
      modeSave: number;
      returnOK: number;
      returnReplace: number;
    };
  };
  const picker = new FilePicker();
  picker.init(window, "Save the chat as Markdown", picker.modeSave);
  picker.appendFilter("Markdown", "*.md");
  picker.defaultString = filename;
  const result = await picker.show();
  if (result !== picker.returnOK && result !== picker.returnReplace) return;
  await zotero().File.putContentsAsync(picker.file, text);
}
