// juena_rag/embedding/base.py.

export const DEFAULT_MAX_BATCH_TEXTS = 64;

export class EmbeddingError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmbeddingError";
  }
}
export class DimensionMismatchError extends EmbeddingError {
  constructor(message: string) {
    super(message);
    this.name = "DimensionMismatchError";
  }
}
export class MisalignedResponseError extends EmbeddingError {
  constructor(message: string) {
    super(message);
    this.name = "MisalignedResponseError";
  }
}

export interface EmbeddingMetadata {
  model: string;
  dimension: number;
  max_input_tokens: number;
}

export interface Embedder {
  readonly metadata: EmbeddingMetadata;
  embed_documents(texts: string[], signal?: AbortSignal): Promise<number[][]>;
  embed_query(text: string, signal?: AbortSignal): Promise<number[]>;
}

/** Place vectors by the index each carries; refuse unless every position is filled exactly once. */
export function take_in_order(indexed: [number, number[]][], expected: number): number[][] {
  if (indexed.length !== expected) {
    throw new MisalignedResponseError(`asked for ${expected} vectors and got ${indexed.length}; refusing rather than guessing which text lost its vector`);
  }
  const ordered: (number[] | null)[] = new Array(expected).fill(null);
  for (const [index, vector] of indexed) {
    if (!(index >= 0 && index < expected)) {
      throw new MisalignedResponseError(`the response claims index ${index}, which is outside the ${expected} texts that were sent`);
    }
    if (ordered[index] !== null) {
      throw new MisalignedResponseError(`the response carries index ${index} twice, so at least one text has no vector of its own`);
    }
    ordered[index] = vector;
  }
  return ordered as number[][];
}

export function check_width(vectors: number[][], dimension: number): void {
  vectors.forEach((vector, position) => {
    if (vector.length !== dimension) {
      throw new DimensionMismatchError(`vector #${position} has ${vector.length} numbers but the configured dimension is ${dimension}`);
    }
  });
}
