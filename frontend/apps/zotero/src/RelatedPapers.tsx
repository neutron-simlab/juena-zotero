// Papers around the open paper, from OpenAlex: what it cites, what cites it, and similar work.
// Read-only: a paper in the library opens there, any other opens its DOI in the browser.

import { useEffect, useId, useState } from "react";
import { Icon, Pressable, moveFocus } from "@juena-zotero/chat";
import type { Client, RelatedKind, RelatedResponse, RelatedWork } from "@juena-zotero/client";
import { explain } from "./engine.tsx";
import { openExternal, selectItem } from "./zotero.ts";

const KINDS: { id: RelatedKind; label: string; empty: string }[] = [
  { id: "references", label: "References", empty: "OpenAlex lists no references for this paper." },
  { id: "citations", label: "Cited by", empty: "OpenAlex knows no papers citing this one yet." },
  { id: "similar", label: "Similar", empty: "OpenAlex suggests no similar papers." },
];

const linkOf = (work: RelatedWork) => (work.doi ? `https://doi.org/${work.doi.replace(/^https?:\/\/doi\.org\//, "")}` : work.url);

export function RelatedPapers({
  client,
  ready,
  itemKey,
  title,
  onBack,
}: {
  client: Client;
  ready: boolean;
  itemKey: string;
  title: string;
  onBack: () => void;
}) {
  const [kind, setKind] = useState<RelatedKind>("references");
  // The panel and the reader's side pane can both show this, in one document.
  const tabIds = useId();
  const [results, setResults] = useState<Partial<Record<RelatedKind, RelatedResponse | string>>>({});

  useEffect(() => {
    if (!ready || results[kind]) return;
    let cancelled = false;
    client
      .getRelated(itemKey, kind)
      .then((r) => !cancelled && setResults((all) => ({ ...all, [kind]: r })))
      .catch((e) => !cancelled && setResults((all) => ({ ...all, [kind]: explain(e) })));
    return () => {
      cancelled = true;
    };
  }, [client, ready, itemKey, kind]);

  const result = results[kind];
  const open = (work: RelatedWork) => {
    if (work.in_library && work.item_key) {
      void selectItem(work.item_key);
      return;
    }
    const link = linkOf(work);
    if (link) openExternal(link);
  };

  return (
    <div className="jz-related">
      <div className="jz-chat-head">
        <button type="button" className="jz-icon-btn" onClick={onBack} title="Back to the chat" aria-label="Back to the chat">
          <Icon name="back" />
        </button>
        <span className="jz-related-title" title={title}>
          Related to “{title}”
        </span>
      </div>
      <div
        className="jz-modes"
        role="tablist"
        aria-label="Related papers"
        onKeyDown={(e) => moveFocus(e, '[role="tab"]', "horizontal")?.click()}
      >
        {KINDS.map((k) => (
          <button
            key={k.id}
            id={`${tabIds}-${k.id}`}
            type="button"
            role="tab"
            aria-selected={kind === k.id}
            tabIndex={kind === k.id ? 0 : -1}
            className={kind === k.id ? "on" : ""}
            onClick={() => setKind(k.id)}
          >
            {k.label}
          </button>
        ))}
      </div>
      <div className="jz-related-list" role="tabpanel" aria-labelledby={`${tabIds}-${kind}`}>
        {!ready ? (
          <p className="muted">Related papers appear once JüNA is set up.</p>
        ) : result === undefined ? (
          <p className="muted">
            <span className="jz-spinner" aria-hidden="true" /> Asking OpenAlex…
          </p>
        ) : typeof result === "string" ? (
          <p className="jz-note bad">Could not load related papers: {result}</p>
        ) : result.source === null ? (
          <p className="muted">OpenAlex does not know this paper (no DOI or title match), so there is nothing to show.</p>
        ) : result.works.length === 0 ? (
          <p className="muted">{KINDS.find((k) => k.id === kind)!.empty}</p>
        ) : (
          <ul>
            {result.works.map((w, i) => (
              <li key={`${w.doi ?? w.title}-${i}`}>
                <Pressable
                  className="jz-related-row"
                  onPress={() => void open(w)}
                  disabled={!w.in_library && !linkOf(w)}
                  title={w.in_library ? "Show it in your library" : linkOf(w) ? `Open ${linkOf(w)}` : "No link known"}
                >
                  <span className="jz-related-name">{w.title}</span>
                  <span className="jz-related-meta">
                    {w.authors.join(", ")}
                    {w.authors.length && w.year ? " · " : ""}
                    {w.year ?? ""}
                    {w.cited_by_count != null && ` · cited ${w.cited_by_count}×`}
                  </span>
                  {w.in_library && <span className="jz-related-badge">In your library</span>}
                </Pressable>
              </li>
            ))}
          </ul>
        )}
      </div>
      <p className="jz-related-foot muted">From OpenAlex. Nothing is added to Zotero.</p>
    </div>
  );
}
