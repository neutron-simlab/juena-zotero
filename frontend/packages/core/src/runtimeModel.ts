// juena-core's RuntimeModelMiddleware: the model (and its reasoning for the thinking level) is chosen
// per message. The choice travels in the run's context, never through AsyncLocalStorage.
// When the chosen model cannot answer, its backup does (juena-core's fallback models).

import { AIMessage } from "@langchain/core/messages";
import { createMiddleware } from "langchain";
import { z } from "zod";
import { DEFAULT_MODEL, type Level, type ModelSettings, backupFor, buildChatModel, currentModelId, findModel } from "./models.ts";

export const turnContext = z.object({
  model: z.string().optional(),
  level: z.enum(["quick", "balanced", "deep"]).optional(),
});
export type TurnContext = z.infer<typeof turnContext>;

/**
 * How long a model that failed is left alone. Blablador blocks a model that is over its limit for 60 s,
 * then for 120 s if it is asked again too soon, and says which in Retry-After.
 */
const REST_MS = 60_000;
const restMs = (error: unknown) => Math.max(REST_MS, 1000 * (Number((error as { headers?: Headers })?.headers?.get?.("retry-after")) || 0));

/** A failed request the same model may well answer a second later: a server error or a lost connection. */
export function isHiccup(error: unknown): boolean {
  const { name = "", status } = (error ?? {}) as { name?: string; status?: number };
  return !["AbortError", "TimeoutError", "ContextOverflowError"].includes(name) && (status === undefined || status >= 500);
}

/** Another model may still answer: this one keeps failing, hangs, is at its limit (each has its own) or is gone. */
function anotherMayAnswer(error: unknown): boolean {
  const { name, status } = (error ?? {}) as { name?: string; status?: number };
  return isHiccup(error) || name === "TimeoutError" || status === 429 || status === 404;
}

export function runtimeModelMiddleware(settings: () => ModelSettings) {
  const restingUntil = new Map<string, number>();
  const resting = (id: string) => (restingUntil.get(id) ?? 0) > Date.now();
  return createMiddleware({
    name: "RuntimeModel",
    contextSchema: turnContext,
    wrapModelCall: async (request, handler) => {
      const context = (request.runtime.context ?? {}) as TurnContext;
      const level: Level = context.level ?? "balanced";
      const chosen = currentModelId(context.model || DEFAULT_MODEL);
      const backup = backupFor(chosen);
      const ask = async (id: string) => {
        // juena-core swaps in the chosen model at temperature 0.
        const reply = await handler({ ...request, model: buildChatModel(settings(), id, level, 0) });
        // An answer the backup wrote says so; a search it asked for needs no note.
        if (id === backup.id && AIMessage.isInstance(reply) && typeof reply.content === "string" && !reply.tool_calls?.length) {
          reply.content += `\n\n_${findModel(chosen)?.label ?? chosen} was not available, so ${backup.label} wrote this answer._`;
        }
        return reply;
      };
      const [first, second] = resting(chosen) && !resting(backup.id) ? [backup.id, chosen] : [chosen, backup.id];
      try {
        return await ask(first);
      } catch (error) {
        if (!anotherMayAnswer(error)) throw error;
        restingUntil.set(first, Date.now() + restMs(error));
        return ask(second);
      }
    },
  });
}
