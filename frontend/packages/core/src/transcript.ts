// juena-core's transcript rules (server/chat/repository.py, utils.py): messages as the UI reads them.

import { AIMessage, BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import type { AnsweredQuestion } from "./askUser.ts";

/** Where a human message keeps the text the user typed and their attachments (juena-core's keys). */
export const DISPLAY_TEXT_KEY = "juena_display_text";
export const DISPLAY_ATTACHMENTS_KEY = "juena_attachments";

export interface ChatMessage {
  type: "human" | "ai" | "tool" | "system" | "custom";
  id?: string | null;
  content: string;
  tool_calls?: { name: string; args: Record<string, unknown>; id: string | null }[];
  tool_call_id?: string | null;
  custom_data?: Record<string, unknown>;
  response_metadata?: Record<string, unknown>;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === "string" ? part : (part as { type?: string; text?: string })?.type === "text" ? (part as { text: string }).text : ""))
      .join("");
  }
  return "";
}

export function toChatMessage(message: BaseMessage): ChatMessage {
  const kwargs = (message.additional_kwargs ?? {}) as Record<string, unknown>;
  if (HumanMessage.isInstance(message)) {
    const attachments = kwargs[DISPLAY_ATTACHMENTS_KEY];
    return {
      type: "human",
      id: message.id ?? null,
      content: typeof kwargs[DISPLAY_TEXT_KEY] === "string" ? (kwargs[DISPLAY_TEXT_KEY] as string) : textOf(message.content),
      ...(Array.isArray(attachments) ? { custom_data: { attachments } } : {}),
    };
  }
  if (AIMessage.isInstance(message)) {
    const reasoning = kwargs.reasoning_content;
    const metadata = (message.response_metadata ?? {}) as Record<string, unknown>;
    return {
      type: "ai",
      id: message.id ?? null,
      content: textOf(message.content),
      tool_calls: (message.tool_calls ?? []).map((c) => ({ name: c.name, args: c.args ?? {}, id: c.id ?? null })),
      response_metadata: { model_name: metadata.model_name ?? metadata.model ?? undefined, ...(metadata.unchecked ? { unchecked: true } : {}) },
      ...(typeof reasoning === "string" && reasoning ? { custom_data: { reasoning } } : {}),
    };
  }
  if (ToolMessage.isInstance(message)) {
    return { type: "tool", id: message.id ?? null, content: textOf(message.content), tool_call_id: message.tool_call_id ?? null };
  }
  return { type: "system", id: message.id ?? null, content: textOf(message.content) };
}

/**
 * The history the UI shows (juena-core's load_thread_messages, tool payloads off as juena-zotero
 * runs it): no system or tool messages, and no AI message that only announces tool calls. A
 * question the user answered goes with the message that asked it, which then stays.
 */
export function transcript(messages: unknown[]): ChatMessage[] {
  const shown: ChatMessage[] = [];
  let asking: ChatMessage | undefined;
  for (const message of messages) {
    if (!(message instanceof BaseMessage)) continue;
    const m = toChatMessage(message);
    if (m.type === "ai") asking = m;
    const answered = ToolMessage.isInstance(message) && (message.artifact?.answered_question as AnsweredQuestion | undefined);
    if (answered && asking) {
      const earlier = (asking.custom_data?.answered_questions as AnsweredQuestion[] | undefined) ?? [];
      asking.custom_data = { ...asking.custom_data, answered_questions: [...earlier, answered] };
    }
    shown.push(m);
  }
  return shown.filter(
    (m) => m.type === "human" || (m.type === "ai" && !(m.tool_calls?.length && m.content.trim() === "" && !m.custom_data?.answered_questions)),
  );
}
