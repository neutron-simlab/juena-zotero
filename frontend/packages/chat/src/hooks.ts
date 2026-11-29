// Server data the chat and library views share: the composer's options and the index job.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatOptions, Client, IndexStateResponse, IndexStatus } from "@juena-zotero/client";

/** The composer's options once `ready`; `null` until then. A new `version` reads them again (after a save). */
export function useChatOptions(client: Pick<Client, "getOptions">, ready: boolean, version = 0): ChatOptions | null {
  const [options, setOptions] = useState<ChatOptions | null>(null);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    client
      .getOptions()
      .then((o) => !cancelled && setOptions(o))
      .catch(() => !cancelled && setOptions(null));
    return () => {
      cancelled = true;
    };
  }, [client, ready, version]);
  return options;
}

const RUNNING_POLL_MS = 2500;

export interface IndexJob {
  status: IndexStatus | null;
  /** Per-item marks; refreshed when a job ends. Empty on a server without the route. */
  state: IndexStateResponse["items"];
  /** Ask again now (after starting a job). */
  refresh: () => Promise<void>;
  running: boolean;
}

/**
 * The index job: read once when the server is ready, then every few seconds while it runs.
 * `idlePollMs` also polls while idle (the plugin, to notice jobs started elsewhere).
 */
export function useIndexJob(
  client: Pick<Client, "getIndexStatus" | "getIndexState">,
  ready: boolean,
  idlePollMs: number | null = null,
): IndexJob {
  const [status, setStatus] = useState<IndexStatus | null>(null);
  const [state, setState] = useState<IndexStateResponse["items"]>({});
  const wasRunning = useRef(false);

  const loadState = useCallback(async () => {
    try {
      setState((await client.getIndexState()).items ?? {});
    } catch {
      // an older server: no per-item marks
    }
  }, [client]);

  const refresh = useCallback(async () => {
    try {
      setStatus(await client.getIndexStatus());
    } catch {
      // the server's own status line reports outages
    }
  }, [client]);

  useEffect(() => {
    if (!ready) return;
    void refresh();
    void loadState();
  }, [ready, refresh, loadState]);

  const running = status?.state === "running";
  useEffect(() => {
    // A job that just ended changed what is indexed.
    if (wasRunning.current && !running) void loadState();
    wasRunning.current = running;
    const delay = running ? RUNNING_POLL_MS : idlePollMs;
    if (!ready || delay === null) return;
    const timer = setTimeout(() => {
      void refresh();
      if (running) void loadState();
    }, delay);
    return () => clearTimeout(timer);
  }, [status, running, ready, idlePollMs, refresh, loadState]);

  return { status, state, refresh, running };
}
