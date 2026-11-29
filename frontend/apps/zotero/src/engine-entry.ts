// content/engine.js: the engine, loaded once per Zotero process into a hidden chrome window by
// bootstrap.js, which then calls JuenaEngineBundle.start(env).
//
// First: give LangChain its AsyncLocalStorage stand-in (Zotero has no async_hooks).
import "@juena-zotero/core/browser/setup.ts";

export { startEngine as start } from "@juena-zotero/engine";
