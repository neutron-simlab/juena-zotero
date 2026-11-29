// juena_rag/reranking/blablador.py: Blablador's reranking model, over fetch.

import { APIError, postJson } from "../http.ts";
import { pyRepr } from "../schema/pydantic.ts";
import { BLABLADOR_BASE_URL } from "../embedding/blablador.ts";
import { RerankFailed, type Reranker } from "./base.ts";

/** The faster of the two reranking models; waiting matters more than the last bit of order. */
export const DEFAULT_RERANK_MODEL = "alias-qwen3-4b-reranking";
/** About ten short documents per request is what the endpoint was seen to accept. */
export const DEFAULT_MAX_DOCUMENTS_PER_REQUEST = 10;
export const DEFAULT_MAX_DOCUMENT_CHARS = 800;

export interface BlabladorRerankerOptions {
  apiKey: string;
  baseURL?: string;
  model?: string;
  maxDocumentsPerRequest?: number;
  maxDocumentChars?: number;
  timeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof fetch;
}

export class BlabladorReranker implements Reranker {
  readonly name: string;
  private readonly options: Required<Omit<BlabladorRerankerOptions, "fetch">> & Pick<BlabladorRerankerOptions, "fetch">;

  constructor(options: BlabladorRerankerOptions) {
    this.options = {
      baseURL: BLABLADOR_BASE_URL, model: DEFAULT_RERANK_MODEL, maxDocumentsPerRequest: DEFAULT_MAX_DOCUMENTS_PER_REQUEST,
      maxDocumentChars: DEFAULT_MAX_DOCUMENT_CHARS, timeoutMs: 10_000, maxRetries: 0, ...options,
    };
    this.options.baseURL = this.options.baseURL.replace(/\/$/, "");
    this.name = this.options.model;
  }

  /** Score every candidate, a few per request, and return the best `n`; the first failed request stops it. */
  async rerank(query: string, candidates: string[], n: number, signal?: AbortSignal): Promise<[number, number][]> {
    const scored: [number, number][] = [];
    for (let start = 0; start < candidates.length; start += this.options.maxDocumentsPerRequest) {
      const group = candidates.slice(start, start + this.options.maxDocumentsPerRequest);
      for (const [position, score] of await this.score(query, group, signal)) scored.push([start + position, score]);
    }
    // Stable, like Python's sort: equal scores keep the incoming (vector-distance) order.
    scored.sort((a, b) => b[1] - a[1]);
    return scored.slice(0, n);
  }

  private async score(query: string, group: string[], signal?: AbortSignal): Promise<[number, number][]> {
    // Python slices by code point; so does Array.from.
    const documents = group.map((text) => Array.from(text).slice(0, this.options.maxDocumentChars).join(""));
    let response: unknown;
    try {
      response = await postJson(`${this.options.baseURL}/rerank`, { model: this.name, query, documents }, {
        fetch: this.options.fetch, apiKey: this.options.apiKey, timeoutMs: this.options.timeoutMs, maxRetries: this.options.maxRetries, signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new RerankFailed(`${this.name}: ${error instanceof APIError ? error.message : String((error as Error)?.message ?? error)}`);
    }
    // Blablador answers a bad API key with 200 and a sentence of plain text.
    const results = response !== null && typeof response === "object" ? (response as { results?: unknown }).results : undefined;
    if (!Array.isArray(results)) {
      throw new RerankFailed(`${this.name} answered without a \`results\` list: ${pyRepr(String(typeof response === "string" ? response : JSON.stringify(response)).slice(0, 200))}`);
    }
    const scores: [number, number][] = [];
    for (const item of results as Record<string, unknown>[]) {
      const index = Number(item?.index);
      const score = Number(item?.relevance_score);
      if (item?.index === undefined || item?.relevance_score === undefined || !Number.isInteger(index) || Number.isNaN(score)) {
        throw new RerankFailed(`${this.name} returned a result without an index and a relevance_score: ${pyRepr(JSON.stringify(item).slice(0, 200))}`);
      }
      scores.push([index, score]);
    }
    const positions = scores.map(([i]) => i).sort((a, b) => a - b);
    if (positions.length !== group.length || positions.some((p, i) => p !== i)) {
      throw new RerankFailed(`${this.name} scored positions [${positions.join(", ")}] for ${group.length} documents`);
    }
    return scores;
  }
}
