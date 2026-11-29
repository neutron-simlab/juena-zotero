// Import first in a browser build (the engine bundle): gives LangChain the AsyncLocalStorage
// stand-in, as @langchain/langgraph's Node entry does with the real one.
import { AsyncLocalStorageProviderSingleton } from "@langchain/core/singletons";
import { AsyncLocalStorage } from "./async_hooks.ts";

AsyncLocalStorageProviderSingleton.initializeGlobalInstance(new AsyncLocalStorage() as never);
