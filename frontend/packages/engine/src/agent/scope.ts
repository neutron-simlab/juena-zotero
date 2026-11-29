// A conversation's scope: one or more papers, a collection, or the whole library
// (src/juena_for_zotero/scope.py). The panel sets it before each message; it travels to the tools
// and the prompt in the run's context.

import { z } from "zod";
import type { Library } from "../library/library.ts";
import { label } from "../library/metadata.ts";

export const MAX_SCOPE_ITEMS = 20;
export const LIBRARY_DESCRIPTION = "the whole library";

export const scopeSchema = z.object({
  collection_key: z.string().nullable().default(null),
  item_keys: z.array(z.string()).default([]),
  /** The page the user is reading, when the scope is one paper. */
  page: z.number().int().nullable().default(null),
  /** Names, not only keys, for the model. */
  description: z.string().default(LIBRARY_DESCRIPTION),
});
export type Scope = z.infer<typeof scopeSchema>;

export const LIBRARY: Scope = { collection_key: null, item_keys: [], page: null, description: LIBRARY_DESCRIPTION };

export const scopeKind = (scope: Scope) => (scope.item_keys.length ? "items" : scope.collection_key ? "collection" : "library");

/** A scope whose description names its papers or collection; keys only if Zotero does not answer. */
export async function buildScope(library: Library, { collectionKey = null, itemKeys = [], page = null }: { collectionKey?: string | null; itemKeys?: string[]; page?: number | null }): Promise<Scope> {
  let description: string;
  try {
    if (itemKeys.length) {
      const described: string[] = [];
      for (const key of itemKeys) {
        let item = await library.item(key);
        // A PDF's key: name the paper it belongs to.
        if (typeof item.parentItem === "string" && item.parentItem) item = await library.item(item.parentItem);
        described.push(`(${label(item)}) “${(typeof item.title === "string" && item.title) || key}”, item key ${key}`);
      }
      description = described.join("; ");
    } else if (collectionKey) {
      const collection = (await library.collections()).find((c) => c.key === collectionKey);
      if (!collection) throw new Error(`no collection ${collectionKey}`);
      description = `the collection “${collection.name}”, key ${collectionKey}`;
    } else {
      description = LIBRARY_DESCRIPTION;
    }
  } catch {
    description = itemKeys.length ? `items ${itemKeys.join(", ")}` : `the collection with key ${collectionKey}`;
  }
  return { collection_key: collectionKey, item_keys: itemKeys, page, description };
}
