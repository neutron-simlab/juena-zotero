// Citation links the agent copies into its answers (src/juena_for_zotero/agent/citations.py). The
// panel catches these links and opens the PDF itself (and highlights the passage when `chunk` is
// given); the path is the one the web app's dev server proxied.

export const CITE_PATH = "/api/zotero/open";

/**
 * A Markdown link that opens the PDF at the page in Zotero. A passage (chunk) is named with the
 * revision its number belongs to: re-indexing can renumber passages, and the link must not then
 * highlight different evidence.
 */
export function cite(label: string, attachmentKey: string, page: number | null, chunk: number | null = null, revision: string | null = null): string {
  let query = `item=${attachmentKey}`;
  if (page) query += `&page=${page}`;
  if (page && chunk !== null) query += `&chunk=${chunk}`;
  if (page && chunk !== null && revision) query += `&rev=${revision}`;
  const text = page ? `(${label}, p. ${page})` : `(${label})`;
  return `[${text}](${CITE_PATH}?${query})`;
}

// "[(Smith 2020, p. 4)](/api/zotero/open?item=…)": the text in brackets, and the link.
const LINKED = /\[(\([^\]]*?\))\]\((\/api\/zotero\/open\?[^)\s"\\]+)\)/g;
// The same text in brackets with no link after it.
const BARE = /\[(\([^\]]*?\))\](?!\()/g;

/** Every citation link in these texts (tool results), by the text the reader sees. */
export function citeLinks(texts: string[]): Map<string, string[]> {
  const links = new Map<string, string[]>();
  for (const text of texts) {
    for (const [, shown, href] of text.matchAll(LINKED)) {
      const known = links.get(shown!) ?? [];
      if (!known.includes(href!)) known.push(href!);
      links.set(shown!, known);
    }
  }
  return links;
}

const target = (href: string) => {
  const q = new URLSearchParams(href.split("?")[1] ?? "");
  return `${q.get("item")}#${q.get("page") ?? ""}`;
};

/**
 * An answer with the links put back on citations the model wrote without one, when a tool gave a
 * citation with exactly that text. Several links with that text but for the same page of the same
 * PDF (other passages there) take the first; links to different places are left alone.
 */
export function relinkCitations(answer: string, links: Map<string, string[]>): string {
  return answer.replace(BARE, (bare, shown: string) => {
    const hrefs = links.get(shown);
    if (!hrefs?.length || new Set(hrefs.map(target)).size !== 1) return bare;
    return `[${shown}](${hrefs[0]})`;
  });
}
