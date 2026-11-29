// Indexing: what a collection has indexed, the running job, and what was skipped or failed.
// Compact in the web sidebar, wide in the Zotero window's Indexing tab.

import { useEffect, useState } from "react";
import { describeError, type Client, type Collection, type IndexStatus, type ItemRow, type ItemsResponse } from "@juena-zotero/client";
import type { IndexJob } from "./hooks.ts";
import { jobTiming } from "./turn.ts";

interface IndexPanelProps {
  client: Pick<Client, "listItems" | "startIndex">;
  ready: boolean;
  /** The selected collection; null for My Library. */
  collection: Collection | null;
  collectionName: (key: string) => string | undefined;
  job: IndexJob;
  wide?: boolean;
}

export function jobName(status: IndexStatus, collectionName: (key: string) => string | undefined): string {
  if (status.target === "items") return "selected papers";
  if (status.collection_key == null) return "whole library";
  return collectionName(status.collection_key) ?? "collection";
}

type Mark = "on" | "off" | "none" | "skipped";

export function IndexPanel({ client, ready, collection, collectionName, job, wide }: IndexPanelProps) {
  const [items, setItems] = useState<ItemsResponse | null>(null);
  const [itemsError, setItemsError] = useState<string | null>(null);
  const [itemsLoading, setItemsLoading] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [, setTick] = useState(0);
  const selectedKey = collection?.key ?? null;
  const { status, running } = job;

  // PDF counts for the selected collection; again when a job ends.
  useEffect(() => {
    setItems(null);
    setItemsError(null);
    if (!ready || !selectedKey) return;
    let cancelled = false;
    setItemsLoading(true);
    client
      .listItems(selectedKey)
      .then((r) => !cancelled && setItems(r))
      .catch((e) => !cancelled && setItemsError(describeError(e)))
      .finally(() => !cancelled && setItemsLoading(false));
    return () => {
      cancelled = true;
    };
  }, [ready, selectedKey, running, client]);

  // The elapsed time moves while a job runs.
  useEffect(() => {
    if (!running || !wide) return;
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [running, wide]);

  const start = async (target: Parameters<Client["startIndex"]>[0]) => {
    setActionError(null);
    setStarting(true);
    try {
      const result = await client.startIndex(target);
      if (result === "busy") setActionError("An indexing job is already running.");
      await job.refresh();
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setStarting(false);
    }
  };

  const markOf = (it: ItemRow): Mark => {
    if (it.indexed) return "on";
    if (job.state[it.key]?.state === "skipped") return "skipped";
    return it.attachment_key ? "off" : "none";
  };
  const markTitle: Record<Mark, string> = {
    on: "Indexed",
    off: "Not indexed yet",
    none: "No PDF",
    skipped: "Skipped: longer than the page limit",
  };

  const pct = status && status.total > 0 ? Math.round((status.done / status.total) * 100) : 0;
  const countPct = items && items.pdf_total > 0 ? Math.round((items.pdf_indexed / items.pdf_total) * 100) : 0;
  const timing = status ? jobTiming(status) : null;

  const itemList = items && items.items.length > 0 && (
    <ul className={wide ? "items-table" : undefined}>
      {items.items.map((it) => {
        const mark = markOf(it);
        const state = job.state[it.key];
        return (
          <li key={it.key} title={it.title}>
            <span className={`dot ${mark}`} title={markTitle[mark]} />
            <span className="item-label">{it.item_type === "attachment" ? it.title : it.label || it.title}</span>
            {wide && <span className="item-title">{it.item_type === "attachment" ? "" : it.title}</span>}
            {mark === "skipped" && state?.state === "skipped" && <span className="item-pages">{state.pages} p</span>}
            {wide && (mark === "off" || mark === "skipped") && (
              <button
                type="button"
                className="btn small"
                disabled={!ready || starting}
                onClick={() => void start(mark === "skipped" ? { item_keys: [it.key], force: true } : { item_keys: [it.key] })}
              >
                {mark === "skipped" ? "Index anyway" : "Index"}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );

  return (
    <div className={`jz-lib index-panel${wide ? " wide" : ""}`}>
      <div className="index-actions">
        <button
          type="button"
          className={`btn${items && items.pdf_indexed < items.pdf_total ? " primary" : ""}`}
          disabled={!ready || running || starting}
          onClick={() => void start(selectedKey ? { collection_key: selectedKey } : { all: true })}
        >
          {running ? "Indexing…" : collection ? `Index ${wide ? `“${collection.name}”` : "collection"}` : "Index whole library"}
        </button>
        {wide && !collection && <span className="muted small">Indexing the whole library takes long; pick a collection to start small.</span>}
      </div>

      {status && status.state !== "idle" && (
        <div className={`job ${status.state}`}>
          <div className="job-line">
            {status.state === "running" && (
              <>
                Indexing {jobName(status, collectionName)} · {status.done}/{status.total}
              </>
            )}
            {status.state === "done" && (
              <>
                Finished {jobName(status, collectionName)} · {status.done}/{status.total}
              </>
            )}
            {status.state === "failed" && <>Indexing {jobName(status, collectionName)} failed</>}
          </div>
          {status.state === "running" && (
            <>
              <div className="progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
                <span style={{ width: `${pct}%` }} />
              </div>
              {status.current && <div className="job-current">Now: {status.current}</div>}
            </>
          )}
          <div className="job-counts">
            <span>
              <strong>{status.indexed ?? 0}</strong> new
            </span>
            <span>
              <strong>{status.unchanged ?? 0}</strong> already indexed
            </span>
            <span>
              <strong>{status.skipped?.length ?? 0}</strong> skipped
            </span>
            <span className={status.errors.length ? "bad" : undefined}>
              <strong>{status.errors.length}</strong> failed
            </span>
          </div>
          {timing && (
            <div className="job-timing muted">
              {status.state === "running" ? "Running for" : "Took"} {timing.elapsed}
              {timing.left && ` · about ${timing.left} left`}
            </div>
          )}
          {status.errors.length > 0 && (
            <details className="job-errors" open={wide}>
              <summary>
                {status.errors.length} error{status.errors.length === 1 ? "" : "s"}
              </summary>
              <ul>
                {status.errors.map((e, i) => (
                  <li key={i}>
                    <strong>{e.title}</strong>: {e.error}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {status.skipped && status.skipped.length > 0 && (
            <details className="job-errors job-skipped" open={wide}>
              <summary>{status.skipped.length} skipped (longer than the page limit)</summary>
              <ul>
                {status.skipped.map((s) => (
                  <li key={s.item_key}>
                    <span>
                      <strong>{s.title}</strong> · {s.pages} pages
                    </span>
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => void start({ item_keys: [s.item_key], force: true })}
                    >
                      Index anyway
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </div>
      )}

      {collection ? (
        itemsLoading && !items ? (
          <p className="muted small">Counting PDFs…</p>
        ) : itemsError ? (
          <p className="error small">{itemsError}</p>
        ) : items ? (
          <div className="counts">
            <div className="counts-line">
              <strong>{items.pdf_indexed}</strong> of <strong>{items.pdf_total}</strong> PDFs indexed
            </div>
            <div className="meter" aria-hidden="true">
              <span style={{ width: `${countPct}%` }} />
            </div>
            {itemList &&
              (wide ? (
                itemList
              ) : (
                <details className="items">
                  <summary>
                    {items.items.length} item{items.items.length === 1 ? "" : "s"}
                  </summary>
                  {itemList}
                </details>
              ))}
          </div>
        ) : null
      ) : (
        <p className="muted small">Select a collection to see its PDFs and their index state, or index the whole library.</p>
      )}
      {actionError && <p className="error small">{actionError}</p>}
    </div>
  );
}
