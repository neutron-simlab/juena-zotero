// juena_rag/store/base.py: what every store shares.

/** How many candidates the index retrieves when a search does not say. */
export const DEFAULT_K = 100;
/** How many hits a search returns when it does not say. */
export const DEFAULT_N = 5;
/** How many of the closest chunks the reranker re-reads, when a search asks for reranking. */
export const DEFAULT_RERANK_CANDIDATES = 20;

/** Base class, so a caller can catch everything this layer raises. */
export class StoreError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreError";
  }
}

/** The table's vector column is not as wide as the embedder's vectors. */
export class DimensionMismatch extends StoreError {
  constructor(message: string) {
    super(message);
    this.name = "DimensionMismatch";
  }
}

/** A write named a source that has to exist first. */
export class SourceNotFound extends StoreError {
  constructor(message: string) {
    super(message);
    this.name = "SourceNotFound";
  }
}

/** What is stored. */
export interface StoreStatus {
  dimension: number;
  sources: number;
  chunks: number;
  embedding_models: string[];
}
