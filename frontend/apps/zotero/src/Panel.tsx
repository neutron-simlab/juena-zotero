// The chat in Zotero's item pane: beside the PDF in reader tabs, under the selected item in the
// library. Paper chat is about that item; Library chat about the collection selected on the left.

import { useEffect, useState } from "react";
import { Icon, moveFocus, useChatOptions, useIndexJob, type BaseScope } from "@juena-zotero/chat";
import type { ThreadContext } from "@juena-zotero/client";
import { ContextChat } from "./ContextChat.tsx";
import { pillText } from "./logic.ts";
import { PaperIndexNote } from "./PaperIndexNote.tsx";
import { EngineNotes, useEngine } from "./engine.tsx";
import { onAsk } from "./store.ts";
import {
  asPaper,
  currentPage,
  openChatWindow,
  openSettings,
  paperOf,
  selectedCollection,
  type ZItem,
} from "./zotero.ts";

export interface PanelProps {
  tabID: string;
  /** "library" for the item pane, "reader" beside a PDF. */
  tabType: string;
  /** The item the pane shows: the selected item, or the reader's parent item. */
  item: ZItem | null;
}

type Mode = "paper" | "library";
const IDLE_INDEX_POLL_MS = 20_000;

export function Panel({ tabID, tabType, item }: PanelProps) {
  const { client, state, ready, recheck } = useEngine();
  const options = useChatOptions(client, ready);
  const job = useIndexJob(client, ready, IDLE_INDEX_POLL_MS);
  const inReader = tabType === "reader";
  const paper = asPaper(paperOf(item));
  const [chosen, setChosen] = useState<Mode>(paper ? "paper" : "library");
  const mode: Mode = chosen === "paper" && !paper ? "library" : chosen;
  const [threadId, setThreadId] = useState<string | null>(null);
  const [quote, setQuote] = useState<{ text: string; seq: number; prompt?: string } | null>(null);

  // "Ask JüNA" in this tab's PDF: quote the selection in this paper's chat.
  useEffect(
    () =>
      onAsk(tabID, ({ text, prompt }) => {
        setChosen("paper");
        setQuote((q) => ({ text, prompt, seq: (q?.seq ?? 0) + 1 }));
      }),
    [tabID],
  );

  const collection = selectedCollection();
  const context: ThreadContext = mode === "paper" && paper ? { kind: "paper", item_key: paper.key } : { kind: "library" };
  const base = (): BaseScope => {
    if (mode === "paper" && paper) return { kind: "paper", itemKey: paper.key, page: inReader ? currentPage(tabID) : null };
    const now = selectedCollection(); // read at send time: the collection on screen
    return now ? { kind: "collection", collectionKey: now.key } : { kind: "library" };
  };

  const modes = (
    <div
      className="jz-modes"
      role="radiogroup"
      aria-label="Chat about"
      onKeyDown={(e) => moveFocus(e, '[role="radio"]')?.click()}
    >
      <button
        type="button"
        role="radio"
        aria-checked={mode === "paper"}
        tabIndex={mode === "paper" ? 0 : -1}
        className={mode === "paper" ? "on" : ""}
        disabled={!paper}
        title={paper ? `Chat about “${paper.title}”` : "Select a paper first"}
        onClick={() => setChosen("paper")}
      >
        Paper
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={mode === "library"}
        tabIndex={mode === "library" ? 0 : -1}
        className={mode === "library" ? "on" : ""}
        title={collection ? `Chat about the collection “${collection.name}”` : "Chat about the whole library"}
        onClick={() => setChosen("library")}
      >
        Library
      </button>
    </div>
  );

  const headerEnd = (
    <>
      {job.running && job.status && (
        <button
          type="button"
          className="jz-pill"
          onClick={() => openChatWindow({ tab: "indexing" })}
          title={job.status.current ? `Now: ${job.status.current}` : "Show the indexing"}
        >
          <span className="jz-spinner" aria-hidden="true" />
          {pillText(job.status.done, job.status.total)}
        </button>
      )}
      <button
        type="button"
        className="jz-icon-btn"
        title="Open in a separate window"
        aria-label="Open in a separate window"
        onClick={() => openChatWindow({ tab: mode, itemKey: paper?.key ?? null, threadId })}
      >
        <Icon name="window" />
      </button>
      <button type="button" className="jz-icon-btn" title="JüNA settings" aria-label="JüNA settings" onClick={openSettings}>
        <Icon name="gear" />
      </button>
    </>
  );

  const placeholder =
    state?.kind === "starting" || state === null
      ? "Starting JüNA…"
      : !ready
        ? "Add your Blablador API key in JüNA's settings first"
        : mode === "paper"
          ? "Ask about this paper…  (@ adds papers, / for actions)"
          : `Ask ${collection ? collection.name : "your library"}…`;

  const intro =
    mode === "paper" ? (
      <div>
        <strong>Ask about this paper.</strong> Answers cite pages; click a citation to open the PDF there. Select text in
        the PDF and choose <em>Ask JüNA</em> to quote it, paste a figure, or type <kbd>@</kbd> to compare with other papers.
      </div>
    ) : (
      <div>
        <strong>Ask your library.</strong> Answers come from your indexed PDFs
        {collection ? ` in ${collection.name}` : ""}, with citations that open the page. For a wider view, open the JüNA{" "}
        <span className="jz-inline-icon">
          window (<Icon name="window" size={12} />).
        </span>
      </div>
    );

  return (
    <div className="jz-panel jz-zotero">
      <ContextChat
        key={mode === "paper" ? `paper:${paper?.key}` : "library"}
        client={client}
        ready={ready}
        options={options}
        context={context}
        base={base}
        baseChip={
          mode === "paper" && paper
            ? { label: "This paper", title: paper.title }
            : collection
              ? { label: collection.name, title: `Collection: ${collection.name}` }
              : null
        }
        paperTitle={mode === "paper" ? paper?.title : undefined}
        variant="panel"
        intro={intro}
        placeholder={placeholder}
        notices={
          <>
            <EngineNotes state={state} />
            {mode === "paper" && paper && <PaperIndexNote client={client} ready={ready} paperKey={paper.key} />}
          </>
        }
        headerStart={modes}
        headerEnd={headerEnd}
        quote={quote}
        onThread={setThreadId}
        onOffline={recheck}
      />
    </div>
  );
}
