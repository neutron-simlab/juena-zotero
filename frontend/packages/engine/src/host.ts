// What the plugin's bootstrap hands the engine when it starts it in the hidden window.

export interface HostEnv {
  /** The Zotero object (from the bootstrap scope). */
  Zotero: any;
  /** <Zotero data directory>/juena: the engine's database and stored documents live here. */
  dataDir: string;
  /** The plugin's version, from its manifest. */
  version: string;
  /** Zotero's debug log. */
  log(message: string): void;
  /** Dev builds only: Phase 0 probes and test routes are available. */
  dev?: boolean;
  /** Set by the engine at start: the fetch with network access (see net.ts). */
  fetch?: typeof fetch;
}
