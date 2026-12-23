// Marks an answer that rests on the model's memory instead of a source (after juena-chatbot's
// unchecked.py), so the panel can say so under it. This is decided from what the tools returned, not
// from what the model says about itself. The mark goes into the answer's response_metadata, which is
// saved with the chat and never sent to a model.

import { AIMessage, type BaseMessage, HumanMessage, ToolMessage } from "@langchain/core/messages";
import { ASK_USER, DISPLAY_ATTACHMENTS_KEY } from "@juena-zotero/core";
import { createMiddleware } from "langchain";
import { REQUEST_ACCESS } from "./access.ts";

/** What the tools return with something to read: a citation, a Zotero item, an outline or a web address. */
const SOURCE = /\/api\/zotero\/open\?item=|"key":"|"heading":"|https?:\/\//;
const LINK = /\]\(([^)\s]+)\)/g;

const textOf = (message: BaseMessage) => (typeof message.content === "string" ? message.content : JSON.stringify(message.content));

/** Whether `answer`, the next message after `messages`, used no source of this chat. */
function isUnchecked(answer: string, messages: BaseMessage[]): boolean {
  const asked = messages.map((m) => HumanMessage.isInstance(m)).lastIndexOf(true);
  const images = messages[asked]?.additional_kwargs[DISPLAY_ATTACHMENTS_KEY];
  if (Array.isArray(images) && images.length) return false;
  const results = (from: number) =>
    messages.slice(from).filter((m) => ToolMessage.isInstance(m) && m.status !== "error" && m.name !== ASK_USER && m.name !== REQUEST_ACCESS).map(textOf);
  if (results(asked + 1).some((text) => SOURCE.test(text))) return false;
  // A follow-up may rest on what the chat read before: it then cites the same place again.
  const earlier = results(0);
  return ![...answer.matchAll(LINK)].some(([, link]) => earlier.some((text) => text.includes(link!)));
}

/** Sits outside the citation links, so a citation that gets its link back counts. */
export function uncheckedAnswerMiddleware() {
  return createMiddleware({
    name: "UncheckedAnswer",
    wrapModelCall: async (request, handler) => {
      const answer = await handler(request);
      if (AIMessage.isInstance(answer) && !answer.tool_calls?.length) {
        const messages = (request.state as { messages: BaseMessage[] }).messages;
        if (isUnchecked(textOf(answer), messages)) answer.response_metadata = { ...answer.response_metadata, unchecked: true };
      }
      return answer;
    },
  });
}
