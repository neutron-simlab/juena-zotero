// What one run knows about its message: juena-core's per-message model and level, plus what
// juena-for-zotero adds (the scope, web search, attached images). Set by the run service from what
// the panel sent before the message, and read by the tools and middleware through runtime.context
// (never through AsyncLocalStorage, which Zotero does not have).

import { z } from "zod";
import { LIBRARY, type Scope, scopeSchema } from "./scope.ts";

export const zoteroContext = z.object({
  model: z.string().optional(),
  level: z.enum(["quick", "balanced", "deep"]).optional(),
  /** The user allows web search for this message. */
  web: z.boolean().optional(),
  scope: scopeSchema.optional(),
  /** Uploads to attach to this message (only on the message that brought them, not on a resume). */
  image_ids: z.array(z.string()).optional(),
});
export type ZoteroContext = z.infer<typeof zoteroContext>;

export const contextOf = (runtime: { context?: unknown } | null | undefined): ZoteroContext => (runtime?.context ?? {}) as ZoteroContext;
export const scopeOf = (runtime: { context?: unknown } | null | undefined): Scope => contextOf(runtime).scope ?? LIBRARY;
