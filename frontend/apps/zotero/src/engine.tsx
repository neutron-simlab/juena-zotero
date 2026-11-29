// The engine as every plugin view needs it: a client, the engine's state (polled, more often while
// it starts or waits for its key), and the notes shown until it is ready.

import { useEffect, useMemo, useState } from "react";
import { ApiError, describeError, type EngineState } from "@juena-zotero/client";
import { engineClient } from "./engineClient.ts";
import { openSettings } from "./zotero.ts";

const POLL_READY_MS = 60_000;
const POLL_WAITING_MS = 3_000;

/** A client for this window's views, and the engine's state. */
export function useEngine() {
  const client = useMemo(() => engineClient(window), []);
  const [state, setState] = useState<EngineState | null>(null);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const next = await client.getEngineState();
      if (stopped) return;
      setState(next);
      const ready = next.kind === "status" && next.status.mode === "ready";
      // While waiting for the key (saved in the Settings window), look again soon.
      if (next.kind !== "failed") timer = setTimeout(check, ready ? POLL_READY_MS : POLL_WAITING_MS);
    };
    void check();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [client, tick]);

  const ready = state?.kind === "status" && state.status.mode === "ready";
  return { client, state, ready, recheck: () => setTick((t) => t + 1) };
}

/** A request error as the plugin shows it. */
export function explain(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return describeError(err);
}

/** Starting, failed and setup notes, with the way out of each. */
export function EngineNotes({ state }: { state: EngineState | null }) {
  if (state?.kind === "starting") {
    return (
      <div className="jz-note" role="status">
        <span className="jz-spinner" aria-hidden="true" /> Starting JüNA…
      </div>
    );
  }
  if (state?.kind === "failed") {
    return (
      <div className="jz-note warn" role="alert">
        <strong>JüNA could not start.</strong> {state.message} Restarting Zotero usually helps; details are in Zotero's
        error console.
      </div>
    );
  }
  if (state?.kind === "status" && state.status.mode === "setup") {
    return (
      <div className="jz-note warn" role="alert">
        <strong>Add your Blablador API key to start.</strong> JüNA uses Helmholtz Blablador for answers and for indexing
        your PDFs.{" "}
        <button type="button" className="jz-btn primary" onClick={openSettings}>
          Open JüNA settings
        </button>
      </div>
    );
  }
  return null;
}
