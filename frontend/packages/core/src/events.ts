// juena-core's stream events (streaming/events.py and processor.py) from LangGraph's stream chunks,
// in the exact shapes the UI's decodeStreamEvent reads: thread, status, token, message, error,
// clarification_required.

import { AIMessage, AIMessageChunk, type BaseMessage, ToolMessage } from "@langchain/core/messages";
import type { ClarificationValue } from "./askUser.ts";
import { toChatMessage } from "./transcript.ts";

export type WireEvent = Record<string, unknown> & { type: string };

/** The activity line for a tool call ("Search your papers: “…”"), as juena-core's TOOL_LABELS. */
export type ToolLabeler = (name: string, args: Record<string, unknown>) => string;

/** Per-run state: which messages were already sent, and whether tokens have started. */
export class EventMapper {
  private readonly seen = new Set<string>();
  private tokensStarted = false;
  private readonly label: ToolLabeler;
  /** Questions already answered (a resumed run must not show its own question again). */
  private readonly ignoredInterrupts: Set<string>;

  constructor(label: ToolLabeler, ignoredInterruptIds: Iterable<string> = []) {
    this.label = label;
    this.ignoredInterrupts = new Set(ignoredInterruptIds);
  }

  start(threadId: string): WireEvent[] {
    return [
      { type: "thread", thread_id: threadId },
      { type: "status", phase: "thinking", label: "Thinking…" },
    ];
  }

  /** Events for one chunk of `agent.stream(..., { streamMode: ["messages", "updates"] })`. */
  map(mode: string, chunk: unknown): WireEvent[] {
    const out: WireEvent[] = [];
    if (mode === "messages") {
      const [message] = chunk as [BaseMessage, unknown];
      if (!AIMessageChunk.isInstance(message)) return out;
      const text = typeof message.content === "string" ? message.content : "";
      if (!text) return out;
      if (!this.tokensStarted) {
        this.tokensStarted = true;
        out.push({ type: "status", phase: "done", label: "" });
      }
      out.push({ type: "token", content: text });
      return out;
    }
    if (mode !== "updates") return out;
    for (const [node, update] of Object.entries(chunk as Record<string, unknown>)) {
      if (node === "__interrupt__") {
        for (const item of update as { id?: string; value?: ClarificationValue }[]) {
          const value = item.value;
          if (value?.kind !== "clarification" || this.ignoredInterrupts.has(item.id ?? "")) continue;
          out.push({
            type: "clarification_required", interrupt_id: item.id ?? "", asked_by: value.asked_by,
            question: value.question, options: value.options ?? [],
          });
        }
        continue;
      }
      const messages = ((update as { messages?: BaseMessage[] } | null)?.messages ?? []) as BaseMessage[];
      for (const message of messages) {
        const id = message.id ?? "";
        if (id && this.seen.has(id)) continue;
        if (id) this.seen.add(id);
        if (AIMessage.isInstance(message)) {
          for (const call of message.tool_calls ?? []) {
            out.push({ type: "status", phase: "tool_call", label: this.label(call.name, call.args ?? {}), tool: call.name, tool_call_id: call.id ?? null });
          }
          const chat = toChatMessage(message);
          if (chat.content.trim()) out.push({ type: "message", content: chat });
          // A new model turn may stream tokens again.
          this.tokensStarted = false;
        } else if (ToolMessage.isInstance(message)) {
          out.push({
            type: "status", phase: "tool", label: `Ran ${message.name ?? "a tool"}`, tool: message.name ?? undefined,
            tool_call_id: message.tool_call_id ?? null, failed: message.status === "error",
          });
        }
      }
    }
    return out;
  }

  finish(): WireEvent[] {
    return [{ type: "status", phase: "done", label: "" }];
  }
}
