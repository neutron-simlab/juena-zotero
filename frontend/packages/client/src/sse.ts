// The chat's stream events (juena-core's wire shapes, as the engine sends them): decode one event.
// A pure function (only a type import), so `node --test` loads it directly.

import type { ChatMessage, StreamEvent } from "./types.ts";

/** Turn one event's JSON into a typed event; `null` for anything that is not a JSON object. */
export function decodeStreamEvent(data: string): StreamEvent | null {
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");

  switch (obj.type) {
    case "thread":
      return { type: "thread", thread_id: str(obj.thread_id) };
    case "token":
      return { type: "token", content: str(obj.content) };
    case "message":
      if (typeof obj.content === "object" && obj.content !== null) {
        return { type: "message", content: obj.content as ChatMessage };
      }
      return { type: "other", raw: obj };
    case "status":
      return {
        type: "status",
        phase: str(obj.phase),
        label: str(obj.label),
        tool: typeof obj.tool === "string" ? obj.tool : undefined,
        tool_call_id: typeof obj.tool_call_id === "string" ? obj.tool_call_id : null,
        failed: obj.failed === true,
      };
    case "error":
      return { type: "error", content: str(obj.content) || "Unknown error" };
    case "clarification_required":
      return {
        type: "clarification_required",
        interrupt_id: str(obj.interrupt_id),
        asked_by: str(obj.asked_by),
        question: str(obj.question),
        options: Array.isArray(obj.options) ? obj.options.filter((o): o is string => typeof o === "string") : [],
      };
    default:
      return { type: "other", raw: obj };
  }
}
