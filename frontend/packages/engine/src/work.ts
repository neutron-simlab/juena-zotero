// Everything the engine is doing (index jobs, answers), so that closing the engine (Zotero quitting,
// the add-on being disabled, updated or reloaded) can stop it all and wait before the database is
// closed.

export interface WorkSummary {
  stopped: string[];
  timedOut: string[];
}

export class Work {
  private readonly running = new Map<symbol, { name: string; controller: AbortController; done: Promise<unknown> }>();
  private closing = false;

  /** Run `fn` with a signal that aborts when the engine closes. Refused once closing has begun. */
  start<T>(name: string, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error(`the engine is closing; ${name} was not started`));
    const key = Symbol(name);
    const controller = new AbortController();
    const done = fn(controller.signal).finally(() => this.running.delete(key));
    this.running.set(key, { name, controller, done: done.catch(() => undefined) });
    return done;
  }

  get names(): string[] {
    return [...this.running.values()].map((w) => w.name);
  }

  /** Abort everything and wait for it to finish, at most `timeoutMs`. */
  async closeAll(timeoutMs: number): Promise<WorkSummary> {
    this.closing = true;
    const entries = [...this.running.values()];
    for (const w of entries) w.controller.abort();
    const timedOut: string[] = [];
    await Promise.all(
      entries.map((w) =>
        Promise.race([
          w.done,
          new Promise((resolve) => setTimeout(() => resolve(timedOut.push(w.name)), timeoutMs)),
        ]),
      ),
    );
    return { stopped: entries.map((w) => w.name).filter((n) => !timedOut.includes(n)), timedOut };
  }
}
