// Web search with Tavily (src/juena_for_zotero/agent/web.py), for when the library has no answer or
// a deeper search is wanted. Over fetch, with the key from JüNA's settings; without a key the tools
// are never offered to the model (see the level middleware).

import { tool } from "langchain";
import { z } from "zod";

export const SEARCH_FAILED = "The web search did not work this time. Answer from the library, or try again later.";
export const READ_FAILED = "This page could not be read. Check the URL, or rely on the search excerpts.";
const NOT_SET_UP = "Web search is not set up (no Tavily key in JüNA's settings).";
const TAVILY = "https://api.tavily.com";

export interface WebDeps {
  /** The Tavily key, or null when web search is not set up. */
  tavilyKey: () => string | null;
  fetch?: typeof fetch;
}

export function makeWebTools({ tavilyKey, fetch: fetchImpl = fetch }: WebDeps) {
  const post = async (path: string, body: unknown, key: string, signal?: AbortSignal) => {
    const response = await fetchImpl(`${TAVILY}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) throw new Error(`Tavily ${path}: HTTP ${response.status}`);
    return response.json() as Promise<Record<string, any>>;
  };

  const webSearch = tool(
    async ({ query, max_results }, runtime) => {
      const key = tavilyKey();
      if (!key) return { error: NOT_SET_UP };
      let result: Record<string, any>;
      try {
        result = await post("/search", { query, max_results: Math.max(1, Math.min(max_results, 8)), topic: "general", include_answer: false }, key, runtime?.signal);
      } catch (error) {
        if (runtime?.signal?.aborted) throw error;
        return { error: SEARCH_FAILED };
      }
      if (!result || result.error) return { error: SEARCH_FAILED };
      return { results: ((result.results ?? []) as Record<string, unknown>[]).map((r) => ({ title: r.title ?? null, url: r.url ?? null, content: r.content ?? null })) };
    },
    {
      name: "web_search",
      description:
        "Search the web for recent or missing information; returns excerpts with their URLs.\n\n" +
        "Use it only when the library has no good evidence, or the user asks for the web.",
      schema: z.object({ query: z.string(), max_results: z.number().int().default(5) }),
    },
  );

  const webRead = tool(
    async ({ url, query }, runtime) => {
      const key = tavilyKey();
      if (!key) return NOT_SET_UP;
      let result: Record<string, any>;
      try {
        result = await post(
          "/extract",
          { urls: [url], extract_depth: "advanced", format: "markdown", include_images: false, ...(query ? { query, chunks_per_source: 3 } : {}) },
          key,
          runtime?.signal,
        );
      } catch (error) {
        if (runtime?.signal?.aborted) throw error;
        return READ_FAILED;
      }
      const page = result?.results?.[0];
      if (!page || result.error) return READ_FAILED;
      const content = String(page.raw_content ?? "").slice(0, 20_000);
      return content ? `Source: ${page.url ?? url}\n\n${content}` : READ_FAILED;
    },
    {
      name: "web_read",
      description:
        "Read one web page found by web_search, for exact wording, numbers or tables.\n\n" +
        "Give `query` to get only the passages about it; omit it to read the whole page.",
      schema: z.object({ url: z.string(), query: z.string().nullable().optional() }),
    },
  );

  return [webSearch, webRead];
}
