// Connect Blablador: the user approves a key on Blablador's page, and the engine collects and saves
// it (packages/engine/src/services/connect.ts). This only shows how the engine's request stands.

import { useEffect, useState } from "react";
import { describeError, type Client, type ConnectionState } from "@juena-zotero/client";

export type ConnectClient = Pick<Client, "connectBlablador" | "getConnection" | "cancelConnection">;

export function ConnectBlablador({
  client,
  connected,
  openLink,
  onConnected,
}: {
  client: ConnectClient;
  /** A key is saved. */
  connected: boolean;
  openLink: (url: string) => void;
  onConnected: () => void;
}) {
  const [state, setState] = useState<ConnectionState>({ step: "idle" });
  const [starting, setStarting] = useState(false);
  const waiting = state.step === "waiting";

  // The Settings window may have been closed while a request was open: show it again.
  useEffect(() => {
    client.getConnection().then(
      (now) => now.step === "waiting" && setState(now),
      () => {},
    );
  }, [client]);

  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    const timer = setInterval(async () => {
      const now = await client.getConnection().catch(() => null);
      if (stopped || !now || now.step === "waiting") return;
      setState(now);
      if (now.ok) onConnected();
    }, 1000);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [client, waiting]);

  const start = async () => {
    setStarting(true);
    setState({ step: "idle" });
    try {
      const now = await client.connectBlablador();
      setState(now);
      if (now.step === "waiting") openLink(now.approve_url);
    } catch (err) {
      setState({ step: "idle", ok: false, message: describeError(err) });
    } finally {
      setStarting(false);
    }
  };

  const cancel = () => {
    setState({ step: "idle" });
    void client.cancelConnection().catch(() => {}); // it also ends by itself
  };

  return (
    <div className="jz-connect">
      {state.step === "waiting" ? (
        <>
          <p>Check that Blablador's page in your browser shows this code, then choose Approve there:</p>
          <p className="jz-connect-code">{state.user_code}</p>
          <p className="hint">If Blablador asks you to sign in, choose Login with JSC, then Helmholtz ID for your institution's account.</p>
          <div className="card-actions">
            <button type="button" className="btn small" onClick={() => openLink(state.approve_url)}>
              Open the page again
            </button>
            <button type="button" className="btn small" onClick={cancel}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="card-actions">
          <button type="button" className={connected ? "btn" : "btn primary"} disabled={starting} onClick={() => void start()}>
            {connected ? "Reconnect Blablador" : "Connect Blablador"}
          </button>
        </div>
      )}
      {/* Always present, so screen readers announce each change. */}
      <div className="jz-connect-status" role="status">
        {state.step === "waiting" ? (
          <>
            <span className="spinner" aria-hidden="true" />
            <span className="muted small">Waiting for your approval. The request expires after 10 minutes.</span>
          </>
        ) : (
          state.message && <span className={`result ${state.ok ? "good" : "bad"}`}>{state.message}</span>
        )}
      </div>
    </div>
  );
}
