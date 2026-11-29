// Papers related to one in the library, from OpenAlex (src/juena_for_zotero/api/related.py):
// references, citing papers and OpenAlex's similar works, each marked when it is already in the
// library. Read-only; no key is needed and no personal data is sent.

import { ItemNotFoundError, type Library } from "../library/library.ts";
import type { ItemData } from "../library/metadata.ts";
import { ServiceError, notFound } from "./errors.ts";

export const OPENALEX = "https://api.openalex.org";
const FIELDS = "id,doi,display_name,publication_year,authorships,cited_by_count,referenced_works,related_works";
const DOI = /10\.\d{4,9}\/[^\s"<>]+/i;
const LIBRARY_DOIS_TTL_MS = 300_000;

type Work = Record<string, any>;

/** The item's DOI from its DOI field, else from Extra or the URL (preprints often keep it there). */
export function doiOf(item: ItemData): string | null {
  for (const text of [item.DOI, item.extra, item.url]) {
    const match = typeof text === "string" && text ? DOI.exec(text) : null;
    if (match) return match[0].replace(/\.+$/, "").toLowerCase();
  }
  return null;
}

const norm = (title: unknown) => String(title ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export type RelatedKind = "references" | "citations" | "similar";

export class Related {
  private readonly library: Library;
  private readonly fetch: typeof fetch;
  private dois: { at: number; map: Promise<Map<string, string>> } | null = null;

  constructor(library: Library, fetchImpl: typeof fetch) {
    this.library = library;
    this.fetch = fetchImpl;
  }

  private async get(path: string, params: Record<string, string | number>): Promise<Work> {
    const query = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)]));
    const response = await this.fetch(`${OPENALEX}${path}?${query}`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw Object.assign(new Error(`OpenAlex ${response.status}`), { status: response.status });
    return response.json() as Promise<Work>;
  }

  private async findWork(item: ItemData): Promise<Work | null> {
    const doi = doiOf(item);
    if (doi) {
      try {
        return await this.get(`/works/doi:${doi}`, { select: FIELDS });
      } catch (error) {
        if (!(error as { status?: number }).status) throw error;
      }
    }
    const title = item.title;
    if (!title) return null;
    const results = ((await this.get("/works", { search: String(title), "per-page": 1, select: FIELDS })).results ?? []) as Work[];
    // A title search can return a different paper: accept only the same title.
    return results[0] && norm(results[0].display_name) === norm(title) ? results[0] : null;
  }

  private async worksByIds(ids: string[]): Promise<Work[]> {
    if (!ids.length) return [];
    const short = ids.map((i) => i.split("/").at(-1)!);
    const found = ((await this.get("/works", { filter: `openalex_id:${short.join("|")}`, "per-page": short.length, select: FIELDS })).results ?? []) as Work[];
    const order = new Map(short.map((id, n) => [id, n]));
    return found.sort((a, b) => (order.get(a.id.split("/").at(-1)) ?? order.size) - (order.get(b.id.split("/").at(-1)) ?? order.size));
  }

  /** DOI → item key for the whole library, kept for a few minutes. */
  private libraryDois(): Promise<Map<string, string>> {
    if (!this.dois || Date.now() - this.dois.at > LIBRARY_DOIS_TTL_MS) {
      const map = this.library.topItems().then((items) => new Map(items.flatMap((item) => {
        const doi = doiOf(item);
        return doi ? [[doi, item.key] as [string, string]] : [];
      })));
      this.dois = { at: Date.now(), map };
      void map.catch(() => (this.dois = null));
    }
    return this.dois.map;
  }

  async related(itemKey: string, kind: RelatedKind = "references", limit = 20) {
    const n = Math.max(1, Math.min(50, Math.floor(limit)));
    let item: ItemData;
    try {
      item = await this.library.item(itemKey);
    } catch (error) {
      if (error instanceof ItemNotFoundError) throw notFound("No such item in the library");
      throw error;
    }
    let work: Work | null;
    let works: Work[];
    try {
      work = await this.findWork(item);
      if (!work) return { source: null, works: [] };
      if (kind === "references") works = await this.worksByIds((work.referenced_works ?? []).slice(0, n));
      else if (kind === "similar") works = await this.worksByIds((work.related_works ?? []).slice(0, n));
      else {
        const id = String(work.id).split("/").at(-1)!;
        works = ((await this.get("/works", { filter: `cites:${id}`, sort: "cited_by_count:desc", "per-page": n, select: FIELDS })).results ?? []) as Work[];
      }
    } catch {
      throw new ServiceError(502, "OpenAlex did not answer; try again later.");
    }
    const dois = await this.libraryDois();
    const doiOfWork = (w: Work) => (String(w.doi ?? "").replace(/^https:\/\/doi\.org\//, "").toLowerCase() || null);
    return {
      source: { openalex_id: work.id, doi: String(work.doi ?? "").replace(/^https:\/\/doi\.org\//, "") || null, title: work.display_name ?? null },
      works: works.map((w) => {
        const doi = doiOfWork(w);
        return {
          title: w.display_name ?? null,
          authors: ((w.authorships ?? []) as { author?: { display_name: string } }[]).slice(0, 3).filter((a) => a.author).map((a) => a.author!.display_name),
          year: w.publication_year ?? null,
          doi,
          url: doi ? `https://doi.org/${doi}` : (w.id ?? null),
          cited_by_count: w.cited_by_count ?? null,
          in_library: Boolean(doi && dois.has(doi)),
          item_key: doi ? (dois.get(doi) ?? null) : null,
        };
      }),
    };
  }
}
