// The engine's fetch. The engine lives in a hidden window created as Firefox's HiddenFrame, whose
// document has no network access (every request fails with "NetworkError"). A sandbox with the
// system principal and its own fetch has network access, streams response bodies, and belongs to
// no window, so it lives exactly as long as the engine. Everything that talks to the network uses
// it: the chat model (ChatOpenAI's `fetch` option), embeddings, the reranker, Tavily, OpenAlex.

export type Fetch = typeof fetch;

export function systemFetch(): Fetch {
  const G = globalThis as any;
  const Cu = G.Components?.utils;
  const principal = G.Services?.scriptSecurityManager?.getSystemPrincipal?.();
  if (!Cu?.Sandbox || !principal) return G.fetch.bind(G); // Node tests: the global fetch works.
  const sandbox = Cu.Sandbox(principal, { wantGlobalProperties: ["fetch"], sandboxName: "JüNA engine network" });
  return ((input: RequestInfo | URL, init?: RequestInit) => sandbox.fetch(input, init)) as Fetch;
}
