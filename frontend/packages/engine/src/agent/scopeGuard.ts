// Which library items a chat may read. Every library tool asks this before it reads or searches:
// the chat's scope (its papers, its collection or the whole library), widened only by papers the
// user allowed in this chat (request_access). Items in Zotero's trash are hidden from every chat.

import { ItemNotFoundError, type Library } from "../library/library.ts";
import type { ItemData } from "../library/metadata.ts";
import { type Scope, scopeKind } from "./scope.ts";

export type Access = { ok: true; top: ItemData } | { ok: false; reason: "unknown" | "trashed" | "outside" };

/** Papers the user allowed in a chat beyond its scope, by chat (thread). */
export interface ScopeApprovals {
  approved(threadId: string): Promise<string[]>;
  approve(threadId: string, itemKey: string): Promise<void>;
}

/** Approvals kept in memory (tests, and runs without a thread). */
export function memoryApprovals(): ScopeApprovals {
  const byThread = new Map<string, Set<string>>();
  return {
    async approved(threadId) {
      return [...(byThread.get(threadId) ?? [])];
    },
    async approve(threadId, itemKey) {
      byThread.set(threadId, (byThread.get(threadId) ?? new Set()).add(itemKey));
    },
  };
}

export class ScopeGuard {
  private readonly library: Library;

  constructor(library: Library) {
    this.library = library;
  }

  /** The item, its parent, and so on up to the top-level item; null when it is not in the library. */
  async chain(key: string): Promise<ItemData[] | null> {
    const chain: ItemData[] = [];
    let next: string | null = key;
    while (next && chain.length < 3) {
      try {
        chain.push(await this.library.item(next));
      } catch (error) {
        if (error instanceof ItemNotFoundError) return null;
        throw error;
      }
      const parent: unknown = chain.at(-1)!.parentItem;
      next = typeof parent === "string" && parent ? parent : null;
    }
    return chain;
  }

  /** The top-level item a key belongs to (a paper for its PDF, note or annotation); null when unknown. */
  async top(key: string): Promise<ItemData | null> {
    return (await this.chain(key))?.at(-1) ?? null;
  }

  /** Whether a chat with this scope, and these allowed papers, may read the item. */
  async check(scope: Scope, allowed: string[], key: string): Promise<Access> {
    const chain = await this.chain(key);
    if (!chain) return { ok: false, reason: "unknown" };
    if (chain.some((item) => item.deleted)) return { ok: false, reason: "trashed" };
    const top = chain.at(-1)!;
    return (await this.covers(scope, allowed, top)) ? { ok: true, top } : { ok: false, reason: "outside" };
  }

  private async covers(scope: Scope, allowed: string[], top: ItemData): Promise<boolean> {
    const kind = scopeKind(scope);
    if (kind === "library" || allowed.includes(top.key)) return true;
    if (kind === "collection") return Array.isArray(top.collections) && (top.collections as string[]).includes(scope.collection_key!);
    // The scope names papers, or their PDFs.
    for (const key of scope.item_keys) if ((await this.top(key))?.key === top.key) return true;
    return false;
  }
}
