// One chat in its context (a paper, or the library), as the panel and the window show it:
// the shared ChatView plus Zotero's link handling (jump to the highlighted passage), notes,
// export, history, and, for a paper, its related papers.

import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ChatView,
  Icon,
  LIBRARY_ACTIONS,
  LinkContext,
  PAPER_ACTIONS,
  answerNoteHtml,
  chatNoteHtml,
  useChat,
  type BaseScope,
  type Exporter,
  type LinkHandlers,
} from "@juena-zotero/chat";
import { ApiError, type ChatOptions, type Client, type ThreadContext } from "@juena-zotero/client";
import { RelatedPapers } from "./RelatedPapers.tsx";
import { zoteroPrefs } from "./store.ts";
import { copyText, openCitation, openExternal, saveNote, saveText, highlightPassages } from "./zotero.ts";

const exporter: Exporter = { copy: copyText, save: saveText };

export interface ContextChatProps {
  client: Client;
  ready: boolean;
  options: ChatOptions | null;
  context: ThreadContext;
  base: () => BaseScope;
  baseChip: { label: string; title?: string } | null;
  /** The paper's title, for a paper chat: enables the Related papers view. */
  paperTitle?: string;
  variant: "panel" | "wide";
  intro: ReactNode;
  placeholder: string;
  notices?: ReactNode;
  headerStart?: ReactNode;
  headerEnd?: ReactNode;
  initialThreadId?: string | null;
  quote?: { text: string; seq: number; prompt?: string } | null;
  /** The open chat changed (for "open in window", and history lists). */
  onThread?: (threadId: string | null) => void;
  onThreadsChanged?: () => void;
  /** The engine could not be reached: the host checks its state again. */
  onOffline?: () => void;
}

export function ContextChat(props: ContextChatProps) {
  const { client, options, context } = props;
  const [notice, setNotice] = useState<string | null>(null);
  const [showRelated, setShowRelated] = useState(false);
  const modelLabels = useMemo(() => new Map((options?.models ?? []).map((m) => [m.id, m.label])), [options]);

  const chat = useChat({
    client,
    history: { imageUrl: client.uploadUrl, modelLabel: (id) => modelLabels.get(id) ?? id },
    onTurnEnd: () => props.onThreadsChanged?.(),
    onChatNamed: () => props.onThreadsChanged?.(),
    onError: (err) => {
      if (err instanceof ApiError && err.status === 503) props.onOffline?.();
    },
  });

  useEffect(() => props.onThread?.(chat.threadId), [chat.threadId]);

  // A paper chat's notes go under the paper; a library chat's into the collection in view.
  const noteTarget = () =>
    context.kind === "paper" ? { parentKey: context.item_key } : { collectionKey: props.base().collectionKey ?? null };

  const links = useMemo<LinkHandlers>(
    () => ({
      onCite: (citation) => {
        void openCitation(citation, client.getPassage).then((found) => {
          if (!found) setNotice(`The cited PDF (${citation.attachmentKey}) is not in this Zotero library.`);
        });
      },
      onExternalLink: openExternal,
      loadPassage: client.getPassage,
      saveNote: (question, answer, meta) => saveNote(answerNoteHtml(question, answer, meta), noteTarget()),
      highlight: (citations) => highlightPassages(citations, client.getPassage),
    }),
    [client, context.kind, context.kind === "paper" ? context.item_key : null],
  );

  const relatedButton =
    context.kind === "paper" && props.paperTitle ? (
      <button
        type="button"
        className={`jz-icon-btn${showRelated ? " on" : ""}`}
        onClick={() => setShowRelated(true)}
        title="Related papers: references, citations, similar work"
        aria-label="Related papers"
      >
        <Icon name="related" />
      </button>
    ) : null;

  return (
    <LinkContext.Provider value={links}>
      {showRelated && context.kind === "paper" && (
        <RelatedPapers
          client={client}
          ready={props.ready}
          itemKey={context.item_key}
          title={props.paperTitle ?? ""}
          onBack={() => setShowRelated(false)}
        />
      )}
      {/* Hidden, not unmounted, while Related shows: the chat keeps its state. */}
      <div className="jz-context" hidden={showRelated}>
        <ChatView
          client={client}
          chat={chat}
          ready={props.ready}
          options={options}
          context={context}
          base={props.base}
          baseChip={props.baseChip}
          prefs={zoteroPrefs}
          variant={props.variant}
          intro={props.intro}
          actions={context.kind === "paper" ? PAPER_ACTIONS : LIBRARY_ACTIONS}
          placeholder={props.placeholder}
          notices={
            <>
              {props.notices}
              {notice && (
                <div className="jz-note bad" role="alert">
                  {notice}{" "}
                  <button type="button" className="jz-link" onClick={() => setNotice(null)}>
                    Dismiss
                  </button>
                </div>
              )}
            </>
          }
          headerStart={props.headerStart}
          headerEnd={
            <>
              {relatedButton}
              {props.headerEnd}
            </>
          }
          history
          autoOpenLatest
          initialThreadId={props.initialThreadId}
          exporter={exporter}
          quote={props.quote}
          onSaveChatNote={(title, messages) => saveNote(chatNoteHtml(title, messages), noteTarget())}
          onThreadsChanged={props.onThreadsChanged}
        />
      </div>
    </LinkContext.Provider>
  );
}
