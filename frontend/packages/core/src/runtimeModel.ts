// juena-core's RuntimeModelMiddleware: the model (and its reasoning for the thinking level) is chosen
// per message. The choice travels in the run's context, never through AsyncLocalStorage.

import { createMiddleware } from "langchain";
import { z } from "zod";
import { DEFAULT_MODEL, type Level, type ModelSettings, buildChatModel } from "./models.ts";

export const turnContext = z.object({
  model: z.string().optional(),
  level: z.enum(["quick", "balanced", "deep"]).optional(),
});
export type TurnContext = z.infer<typeof turnContext>;

export function runtimeModelMiddleware(settings: () => ModelSettings) {
  return createMiddleware({
    name: "RuntimeModel",
    contextSchema: turnContext,
    wrapModelCall: (request, handler) => {
      const context = (request.runtime.context ?? {}) as TurnContext;
      const level: Level = context.level ?? "balanced";
      // juena-core swaps in the chosen model at temperature 0.
      return handler({ ...request, model: buildChatModel(settings(), context.model || DEFAULT_MODEL, level, 0) });
    },
  });
}
