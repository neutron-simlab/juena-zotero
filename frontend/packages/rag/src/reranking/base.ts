// juena_rag/reranking/base.py.

/** The one failure a search recovers from: it answers in vector-distance order instead. */
export class RerankFailed extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RerankFailed";
  }
}

export interface Reranker {
  readonly name: string;
  /** (index into candidates, score) for the best `n`, best first. */
  rerank(query: string, candidates: string[], n: number, signal?: AbortSignal): Promise<[number, number][]>;
}
