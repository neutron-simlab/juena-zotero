// Whether the paper a chat is about is indexed, and the button that indexes it.

import { useEffect, useState } from "react";
import type { Client, IndexStatus, ItemStatus } from "@juena-zotero/client";
import { explain } from "./engine.tsx";

const INDEX_POLL_MS = 3_000;

export function PaperIndexNote({ client, ready, paperKey }: { client: Client; ready: boolean; paperKey: string }) {
  const [status, setStatus] = useState<ItemStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [indexing, setIndexing] = useState(false);
  const [job, setJob] = useState<IndexStatus | null>(null);

  useEffect(() => {
    setStatus(null);
    setError(null);
    setIndexing(false);
  }, [paperKey, ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const item = await client.getItem(paperKey);
        if (cancelled) return;
        setStatus(item);
        if (!indexing) return;
        if (item.indexed) {
          setIndexing(false);
          return;
        }
        const current = await client.getIndexStatus();
        if (cancelled) return;
        setJob(current);
        if (current.state === "running") {
          timer = setTimeout(load, INDEX_POLL_MS);
        } else {
          setIndexing(false);
          const failure = current.errors[current.errors.length - 1];
          setError(failure ? `Indexing failed: ${failure.error}` : "The index job ended without indexing this paper.");
        }
      } catch (e) {
        if (!cancelled) setError(explain(e));
      }
    };
    void load();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [client, ready, paperKey, indexing]);

  /** `force` indexes the paper even when it is longer than the page limit. */
  const indexPaper = async (force = false) => {
    setError(null);
    try {
      const result = await client.startIndex(force ? { item_keys: [paperKey], force } : { item_keys: [paperKey] });
      if (result === "busy") setError("Another index job is running and did not take this paper.");
      else setIndexing(true);
    } catch (e) {
      setError(explain(e));
    }
  };

  if (!ready || !(error || (status && !status.indexed))) return null;
  const tooLong = status?.pdfs.find((p) => p.on_disk && p.too_long) ?? null;

  return (
    <div className={`jz-note ${error ? "bad" : "info"}`}>
      {error ? (
        <>Couldn't check this paper: {error}</>
      ) : status && status.pdfs.length === 0 ? (
        <>This item has no PDF, so there is no text to search. Its metadata and notes can still be read.</>
      ) : status && !status.pdfs.some((p) => p.on_disk) ? (
        <>The PDF is not on this computer (not synced yet, or a linked file), so it cannot be indexed.</>
      ) : indexing ? (
        <>
          <span className="jz-spinner" aria-hidden="true" /> Indexing this paper…
          {job?.state === "running" && job.current && (
            <div className="jz-job">
              Now: {job.current} · {job.done}/{job.total}
            </div>
          )}
        </>
      ) : tooLong ? (
        <>
          This PDF has {tooLong.pages} pages, more than the {status?.max_pages}-page limit, so it is not indexed
          automatically.{" "}
          <button type="button" className="jz-btn primary" onClick={() => void indexPaper(true)}>
            Index anyway
          </button>
        </>
      ) : (
        <>
          This paper is not indexed yet, so answers cannot quote it.{" "}
          <button type="button" className="jz-btn primary" onClick={() => void indexPaper()}>
            Index this paper
          </button>
        </>
      )}
    </div>
  );
}
