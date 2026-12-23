// juena_rag/embedding/blablador.py: the Blablador embedding model, over fetch.

import { APIError, postJson } from "../http.ts";
import { DEFAULT_MAX_BATCH_TEXTS, type Embedder, type EmbeddingMetadata, check_width, take_in_order } from "./base.ts";

export const BLABLADOR_BASE_URL = "https://api.blablador.fz-juelich.de/v1";
/** Used verbatim in the request and in the `embedding_model` column. */
export const DEFAULT_EMBEDDING_MODEL = "alias-qwen3-8b-embeddings";
/** Fixed: the endpoint rejects a `dimensions` parameter. */
export const DEFAULT_DIMENSION = 4096;
export const DEFAULT_MAX_INPUT_TOKENS = 8192;

export interface BlabladorEmbedderOptions {
  apiKey: string;
  baseURL?: string;
  model?: string;
  dimension?: number;
  maxInputTokens?: number;
  maxBatchTexts?: number;
  /** Queries are wrapped as "Instruct: {task}\nQuery: {text}" when set. */
  queryInstruction?: string | null;
  timeoutMs?: number;
  maxRetries?: number;
  /** For one question, its retries included: somebody waits for the answer. */
  queryTimeoutMs?: number;
  fetch?: typeof fetch;
}

export class BlabladorEmbedder implements Embedder {
  readonly metadata: EmbeddingMetadata;
  private readonly options: Required<Omit<BlabladorEmbedderOptions, "fetch" | "queryInstruction">> & Pick<BlabladorEmbedderOptions, "fetch" | "queryInstruction">;

  constructor(options: BlabladorEmbedderOptions) {
    this.options = {
      baseURL: BLABLADOR_BASE_URL, model: DEFAULT_EMBEDDING_MODEL, dimension: DEFAULT_DIMENSION,
      maxInputTokens: DEFAULT_MAX_INPUT_TOKENS, maxBatchTexts: DEFAULT_MAX_BATCH_TEXTS, queryInstruction: null,
      timeoutMs: 60_000, maxRetries: 3, queryTimeoutMs: 10_000, ...options,
    };
    this.options.baseURL = this.options.baseURL.replace(/\/$/, "");
    this.metadata = { model: this.options.model, dimension: this.options.dimension, max_input_tokens: this.options.maxInputTokens };
  }

  /** Embed chunks a batch at a time; whole texts only, never cut to fit (the ceiling is not enforced). */
  async embed_documents(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const out: number[][] = [];
    for (let start = 0; start < texts.length; start += this.options.maxBatchTexts) {
      out.push(...(await this.embed(texts.slice(start, start + this.options.maxBatchTexts), signal)));
    }
    return out;
  }

  /**
   * Embed one question, wrapped as an instruction if one is configured. It fails after
   * `queryTimeoutMs`, so a service that hangs does not hold up the answer (juena-rag's codes-mcp).
   */
  async embed_query(text: string, signal?: AbortSignal): Promise<number[]> {
    const query = this.options.queryInstruction ? `Instruct: ${this.options.queryInstruction}\nQuery: ${text}` : text;
    const limit = AbortSignal.timeout(this.options.queryTimeoutMs);
    try {
      return (await this.embed([query], signal ? AbortSignal.any([signal, limit]) : limit))[0]!;
    } catch (error) {
      if (!limit.aborted || signal?.aborted) throw error;
      throw new APIError(null, `The embedding service did not answer within ${this.options.queryTimeoutMs / 1000} s.`);
    }
  }

  private async embed(block: string[], signal?: AbortSignal): Promise<number[][]> {
    const response = (await postJson(
      `${this.options.baseURL}/embeddings`,
      { input: block, model: this.options.model, encoding_format: "float" },
      { fetch: this.options.fetch, apiKey: this.options.apiKey, timeoutMs: this.options.timeoutMs, maxRetries: this.options.maxRetries, signal },
    )) as { data?: { index: number; embedding: number[] }[] };
    const vectors = take_in_order((response.data ?? []).map((item) => [item.index, item.embedding]), block.length);
    check_width(vectors, this.options.dimension);
    return vectors;
  }
}
