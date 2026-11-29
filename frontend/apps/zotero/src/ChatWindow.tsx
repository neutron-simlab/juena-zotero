// The JüNA window: Paper chat (follows the paper open in Zotero, unless pinned), Library chat
// (collections and chats on the left) and Indexing.

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChatList,
  CollectionTree,
  Icon,
  IndexPanel,
  moveFocus,
  useChatOptions,
  useIndexJob,
  type BaseScope,
} from "@juena-zotero/chat";
import { describeError, type Collection, type ThreadRow } from "@juena-zotero/client";
import { ContextChat } from "./ContextChat.tsx";
import { pillText } from "./logic.ts";
import { PaperIndexNote } from "./PaperIndexNote.tsx";
import { EngineNotes, useEngine } from "./engine.tsx";
import {
  activePaper,
  asPaper,
  currentPage,
  openSettings,
  paperOf,
  selectedCollection,
  zotero,
  type Paper,
  type WindowArgs,
  type WindowTab,
} from "./zotero.ts";

type Front = { paper: Paper; tabID: string | null };

/** How the window is told to switch tab or paper, and to quote a selection. */
export interface WindowControl {
  navigate: (args: WindowArgs) => void;
  ask: (request: { itemKey: string | null; text: string; prompt?: string }) => void;
}

function paperByKey(key: string): Front | null {
  const Z = zotero();
  const item = Z.Items.getByLibraryAndKey(Z.Libraries.userLibraryID, key);
  const paper = asPaper(paperOf(item || null));
  if (!paper) return null;
  const active = activePaper();
  return { paper, tabID: active?.paper.key === paper.key ? active.tabID : null };
}

const TABS: { id: WindowTab; label: string }[] = [
  { id: "paper", label: "Paper chat" },
  { id: "library", label: "Library chat" },
  { id: "indexing", label: "Indexing" },
];

export function ChatWindow({ initial, control }: { initial: WindowArgs; control: (c: WindowControl) => void }) {
  const { client, state, ready, recheck } = useEngine();
  const options = useChatOptions(client, ready);
  const job = useIndexJob(client, ready, 15_000);
  const [tab, setTab] = useState<WindowTab>(initial.tab);

  // ------------------------------------------------------------ the paper: the one in front, unless pinned
  const [pinned, setPinned] = useState(false);
  const [front, setFront] = useState<Front | null>(() => (initial.itemKey ? paperByKey(initial.itemKey) : activePaper()));
  const [paperThread, setPaperThread] = useState<{ id: string | null; seq: number }>({
    id: initial.tab === "paper" ? (initial.threadId ?? null) : null,
    seq: 0,
  });
  const [quote, setQuote] = useState<{ text: string; seq: number; prompt?: string } | null>(null);

  const follow = useCallback(() => {
    if (pinned) return;
    const now = activePaper();
    if (now) setFront((f) => (f && f.paper.key === now.paper.key && f.tabID === now.tabID ? f : now));
  }, [pinned]);

  useEffect(() => {
    const Z = zotero();
    const id = Z.Notifier.registerObserver(
      { notify: (event, type) => type === "tab" && (event === "select" || event === "load") && follow() },
      ["tab"],
      "juena-chat-window",
    );
    window.addEventListener("focus", follow);
    return () => {
      Z.Notifier.unregisterObserver(id);
      window.removeEventListener("focus", follow);
    };
  }, [follow]);

  // ------------------------------------------------------------ library: collections and chats
  const [collections, setCollections] = useState<Collection[]>([]);
  const [collectionsError, setCollectionsError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(
    () => initial.collectionKey ?? selectedCollection()?.key ?? null,
  );
  const [threads, setThreads] = useState<ThreadRow[]>([]);
  const [libraryThread, setLibraryThread] = useState<{ id: string | null; seq: number }>({
    id: initial.tab === "library" ? (initial.threadId ?? null) : null,
    seq: 0,
  });
  const [activeLibraryThread, setActiveLibraryThread] = useState<string | null>(null);

  useEffect(() => {
    if (!ready) return;
    client
      .listCollections()
      .then(setCollections)
      .catch((e) => setCollectionsError(describeError(e)));
  }, [client, ready]);

  const refreshThreads = useCallback(() => {
    if (!ready) return;
    client
      .listThreads({ kind: "library" })
      .then(setThreads)
      .catch(() => undefined);
  }, [client, ready]);
  useEffect(refreshThreads, [refreshThreads]);

  const byKey = useMemo(() => new Map(collections.map((c) => [c.key, c])), [collections]);
  const selected = selectedKey ? byKey.get(selectedKey) ?? null : null;

  // ------------------------------------------------------------ told from outside
  useEffect(() => {
    control({
      navigate: (args) => {
        setTab(args.tab);
        if (args.tab === "paper") {
          const target = args.itemKey ? paperByKey(args.itemKey) : activePaper();
          if (target) {
            setFront(target);
            setPinned(false);
          }
          setPaperThread((t) => ({ id: args.threadId ?? null, seq: t.seq + 1 }));
        } else if (args.collectionKey !== undefined) {
          setSelectedKey(args.collectionKey ?? null);
        }
        if (args.tab === "library" && args.threadId) setLibraryThread((t) => ({ id: args.threadId!, seq: t.seq + 1 }));
      },
      ask: ({ itemKey, text, prompt }) => {
        setTab("paper");
        if (itemKey && !pinned) {
          const target = paperByKey(itemKey);
          if (target) setFront(target);
        }
        setQuote((q) => ({ text, prompt, seq: (q?.seq ?? 0) + 1 }));
      },
    });
  }, [control, pinned]);

  // ------------------------------------------------------------ title
  useEffect(() => {
    const what =
      tab === "paper" ? (front ? front.paper.title : "Paper chat") : tab === "library" ? "Library chat" : "Indexing";
    document.title = `JüNA — ${what}`;
  }, [tab, front]);

  // ------------------------------------------------------------ views
  const notices = <EngineNotes state={state} />;

  const paperBase = (): BaseScope =>
    front ? { kind: "paper", itemKey: front.paper.key, page: currentPage(front.tabID) } : { kind: "library" };
  const libraryBase = (): BaseScope => (selectedKey ? { kind: "collection", collectionKey: selectedKey } : { kind: "library" });

  const paperView = front ? (
    <ContextChat
      key={`paper:${front.paper.key}:${paperThread.seq}`}
      client={client}
      ready={ready}
      options={options}
      context={{ kind: "paper", item_key: front.paper.key }}
      base={paperBase}
      baseChip={{ label: "This paper", title: front.paper.title }}
      paperTitle={front.paper.title}
      variant="wide"
      intro={
        <div>
          <strong>Ask about “{front.paper.title}”.</strong> This window follows the paper open in Zotero; pin it to stay on
          this one. Citations open the page in Zotero’s reader.
        </div>
      }
      placeholder="Ask about this paper…  (@ adds papers, / for actions)"
      notices={
        <>
          {notices}
          <PaperIndexNote client={client} ready={ready} paperKey={front.paper.key} />
        </>
      }
      headerStart={
        <div className="jz-paper-head">
          <button
            type="button"
            className={`jz-icon-btn${pinned ? " on" : ""}`}
            aria-pressed={pinned}
            aria-label="Pin to this paper"
            title={pinned ? "Pinned: stays on this paper. Click to follow Zotero again" : "Pin: stay on this paper"}
            onClick={() => (pinned ? (setPinned(false), follow()) : setPinned(true))}
          >
            <Icon name="pin" />
          </button>
          <span className="jz-paper-title" title={front.paper.title}>
            {front.paper.title}
          </span>
        </div>
      }
      initialThreadId={paperThread.id}
      quote={quote}
      onOffline={recheck}
    />
  ) : (
    <div className="jz-chat jz-view wide">
      {notices}
      <div className="jz-empty">Open a paper in Zotero, or select one in the library, to chat about it here.</div>
    </div>
  );

  const libraryView = (
    <div className="jz-window-split">
      <aside className="jz-window-side">
        <div className="jz-side-title">Collection</div>
        <CollectionTree
          collections={collections}
          error={collectionsError}
          ready={ready}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
        />
        <div className="jz-side-title">Chats</div>
        <ChatList
          chats={threads}
          activeThreadId={activeLibraryThread}
          onOpen={(id) => setLibraryThread((t) => ({ id, seq: t.seq + 1 }))}
          ready={ready}
          empty="No library chats yet."
        />
      </aside>
      <ContextChat
        key={`library:${libraryThread.seq}`}
        client={client}
        ready={ready}
        options={options}
        context={{ kind: "library" }}
        base={libraryBase}
        baseChip={selected ? { label: selected.name, title: `Collection: ${selected.name}` } : null}
        variant="wide"
        intro={
          <div>
            <strong>Ask your library.</strong> Answers come from your indexed PDFs
            {selected ? ` in ${selected.name}` : ""}; pick a collection on the left to narrow it down, or type{" "}
            <kbd>@</kbd> to name papers.
          </div>
        }
        placeholder={`Ask ${selected ? selected.name : "your library"}…`}
        notices={notices}
        initialThreadId={libraryThread.id}
        onThread={setActiveLibraryThread}
        onThreadsChanged={refreshThreads}
        onOffline={recheck}
      />
    </div>
  );

  const indexingView = (
    <div className="jz-window-split">
      <aside className="jz-window-side">
        <div className="jz-side-title">Collection</div>
        <CollectionTree
          collections={collections}
          error={collectionsError}
          ready={ready}
          selectedKey={selectedKey}
          onSelect={setSelectedKey}
        />
      </aside>
      <section className="jz-window-main jz-chat">
        {notices}
        <h2 className="jz-window-heading">{selected ? selected.name : "My Library"}</h2>
        <IndexPanel
          client={client}
          ready={ready}
          collection={selected}
          collectionName={(key) => byKey.get(key)?.name}
          job={job}
          wide
        />
      </section>
    </div>
  );

  return (
    <div className="jz-window jz-zotero jz-chat">
      <div className="jz-window-tabs">
        <div
          className="jz-window-tablist"
          role="tablist"
          aria-label="JüNA"
          onKeyDown={(e) => moveFocus(e, '[role="tab"]', "horizontal")?.click()}
        >
          {TABS.map((t) => (
            <button
              key={t.id}
              id={`jz-tab-${t.id}`}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              tabIndex={tab === t.id ? 0 : -1}
              className={tab === t.id ? "on" : ""}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <span className="jz-spacer" />
        {job.running && job.status && tab !== "indexing" && (
          <button type="button" className="jz-pill" onClick={() => setTab("indexing")}>
            <span className="jz-spinner" aria-hidden="true" />
            {pillText(job.status.done, job.status.total)}
          </button>
        )}
        <button type="button" className="jz-icon-btn" title="JüNA settings" aria-label="JüNA settings" onClick={openSettings}>
          <Icon name="gear" />
        </button>
      </div>
      <div className="jz-window-body">
        {/* Kept mounted, so switching tabs keeps each chat as it was. */}
        <div className="jz-window-pane" role="tabpanel" aria-labelledby="jz-tab-paper" hidden={tab !== "paper"}>
          {paperView}
        </div>
        <div className="jz-window-pane" role="tabpanel" aria-labelledby="jz-tab-library" hidden={tab !== "library"}>
          {libraryView}
        </div>
        <div className="jz-window-pane" role="tabpanel" aria-labelledby="jz-tab-indexing" hidden={tab !== "indexing"}>
          {indexingView}
        </div>
      </div>
    </div>
  );
}
