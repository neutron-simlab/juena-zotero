// Stand-in for node:async_hooks in Zotero (browsers have no AsyncLocalStorage).
//
// It carries a store through synchronous code only: `getStore()` inside `run(store, fn)` sees the
// store until fn's first `await`. That is enough for LangGraph's interrupt() when a tool hands over
// its own config (see ../askUser.ts). Engine code must never rely on it after an await: the thread
// and the turn travel in `runtime.context` instead.
export class AsyncLocalStorage<T> {
  #store: T | undefined = undefined;
  getStore(): T | undefined {
    return this.#store;
  }
  run<R>(store: T, fn: (...args: unknown[]) => R, ...args: unknown[]): R {
    const previous = this.#store;
    this.#store = store;
    try {
      return fn(...args);
    } finally {
      this.#store = previous;
    }
  }
  enterWith(store: T): void {
    this.#store = store;
  }
  exit<R>(fn: (...args: unknown[]) => R, ...args: unknown[]): R {
    return this.run(undefined as T, fn, ...args);
  }
  disable(): void {
    this.#store = undefined;
  }
}
export default { AsyncLocalStorage };
