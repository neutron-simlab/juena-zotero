// A private stand-in for Node's `process`, put at the top of the engine bundle (esbuild banner)
// and referred to through `define: { process: "__juenaProcess" }`. It has no `versions.node`, so
// no library takes Zotero for Node, and it never touches Zotero's own globals.
const __juenaProcess = {
  env: { NODE_ENV: "production", LANGCHAIN_CALLBACKS_BACKGROUND: "false" },
  platform: "browser",
  version: "",
  versions: {},
  argv: [],
  cwd: () => "/",
  nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
};
