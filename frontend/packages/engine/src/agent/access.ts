// request_access: the agent asks the user to let this chat read a paper outside its scope. The
// question is a card like ask_user's, but written here, not by the model, and the approval is
// recorded here from the user's own answer: the model cannot widen a chat by itself. By key, the
// card names the paper; by search, Zotero is searched on the agent's behalf and only the user sees
// the matches. The model learns a paper's key and title only once the user has allowed it.

import { answeredResult, clarification, interruptWith } from "@juena-zotero/core";
import { tool } from "langchain";
import { z } from "zod";
import type { Library } from "../library/library.ts";
import { type ItemData, label } from "../library/metadata.ts";
import { scopeOf } from "./runContext.ts";
import { type ScopeApprovals, ScopeGuard } from "./scopeGuard.ts";
import { threadIdOf } from "./tools.ts";

export const REQUEST_ACCESS = "request_access";
export const ALLOW = "Allow";
export const DENY = "Don't allow";
export const NONE_OF_THESE = "None of these";
const CANDIDATES = 3;
const OPTION_CHARS = 90;

const titleOf = (item: ItemData) => (typeof item.title === "string" && item.title ? item.title : item.key);
/** How a paper appears on the card: "(Smith 2020) Title", cut to fit a button. */
function optionFor(item: ItemData): string {
  const text = `(${label(item)}) ${titleOf(item)}`;
  return [...text].length <= OPTION_CHARS ? text : `${[...text].slice(0, OPTION_CHARS - 1).join("")}…`;
}

export function requestAccessTool({ library, approvals, askedBy }: { library: Library; approvals: ScopeApprovals; askedBy: string }) {
  const guard = new ScopeGuard(library);

  return tool(
    async ({ item_key, query, reason }, config) => {
      const threadId = threadIdOf(config);
      if (!threadId) return { allowed: false, note: "This run has no chat to widen." };
      const scope = scopeOf(config as never);
      const allowed = await approvals.approved(threadId);
      const why = reason.trim();

      let candidates: ItemData[];
      if (item_key) {
        const access = await guard.check(scope, allowed, item_key);
        if (access.ok) return { allowed: true, note: "It is already in this chat's scope; read it directly." };
        if (access.reason !== "outside") return { allowed: false, error: `No readable item with key ${item_key} (unknown or in the trash).` };
        candidates = [(await guard.top(item_key))!];
      } else if (query?.trim()) {
        candidates = [];
        for (const item of await library.topItems({ text: query.trim(), limit: 20 })) {
          const access = await guard.check(scope, allowed, item.key);
          if (!access.ok && access.reason === "outside" && !candidates.some((c) => c.key === item.key)) candidates.push(item);
          if (candidates.length === CANDIDATES) break;
        }
        if (!candidates.length) return { allowed: false, note: "No paper outside this chat's scope matches that search." };
      } else {
        return { allowed: false, error: "Give item_key, or a query to search the library with." };
      }

      // The card: written here; the options are the user's to click.
      const byOption = new Map(candidates.map((item) => [optionFor(item), item]));
      const question =
        candidates.length === 1 && item_key
          ? `JüNA asks to also read “${titleOf(candidates[0]!)}” (${label(candidates[0]!)}) in this chat. ${why}`
          : `JüNA asks to also read a paper outside this chat. ${why} Which one may it read?`;
      const options = candidates.length === 1 && item_key ? [ALLOW, DENY] : [...byOption.keys(), NONE_OF_THESE];
      const answer = String(interruptWith<unknown>(config, clarification(askedBy, question, options)) ?? "").trim();
      const result = (value: object) => answeredResult(config, JSON.stringify(value), { question, answer });

      const chosen = candidates.length === 1 && item_key ? (answer === ALLOW ? candidates[0]! : null) : (byOption.get(answer) ?? null);
      if (!chosen) return result({ allowed: false, note: "The user did not allow it. Answer without it, and say what is missing." });
      await approvals.approve(threadId, chosen.key);
      return result({
        allowed: true,
        item_key: chosen.key,
        label: label(chosen),
        title: titleOf(chosen),
        note: "It is now in this chat's scope: read it with library_read, paper_read, or library_retrieve with its item_key.",
      });
    },
    {
      name: REQUEST_ACCESS,
      description:
        "Ask the user to let this chat read a paper outside its scope. The library tools only see the chat's scope; " +
        "this is the only way to read anything else, and only the user can allow it.\n\n" +
        "Give item_key when you know it, or a query (title words, author, year) to search the library: the user then " +
        "sees up to three matches and picks one. Say in reason why you need it. Returns the paper's key and title if " +
        "the user allows it.",
      schema: z.object({
        item_key: z.string().nullable().optional(),
        query: z.string().nullable().optional(),
        reason: z.string().trim().min(1, "say why you need the paper"),
      }),
    },
  );
}
