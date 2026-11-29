// The embedder's own tokenizer, so chunks are sized for the model that embeds them (as
// juena_for_zotero.indexing.chunks does with the Hugging Face tokenizer in Python).
//
// @huggingface/tokenizers gives the same counts as Python's `transformers` tokenizer for this model:
// checked on 12,912 texts (all chunks of 223 papers plus Unicode edge cases), 0 differences.
// tokenizer.json (11 MB) ships in the add-on at the pinned revision below; it is loaded only while
// indexing and released afterwards.

import { Tokenizer } from "@huggingface/tokenizers";

export const QWEN3_TOKENIZER = {
  repo: "Qwen/Qwen3-Embedding-8B",
  /** The revision the add-on ships; a different file could count differently. */
  revision: "1d8ad4ca9b3dd8059ad90a75d4983776a23d44af",
} as const;

export interface TokenCounter {
  /** Tokens in `text`, without special tokens (as `encode(text, add_special_tokens=False)`). */
  count(text: string): number;
}

export function tokenCounter(tokenizerJson: unknown, tokenizerConfig: unknown): TokenCounter {
  const tokenizer = new Tokenizer(tokenizerJson as never, tokenizerConfig as never);
  return { count: (text) => tokenizer.encode(text, { add_special_tokens: false }).ids.length };
}

/** The tokenizer bundled in the add-on (content/tokenizer/), inside Zotero. */
export async function bundledTokenCounter(): Promise<TokenCounter> {
  const json = async (name: string) => (await fetch(`chrome://juena-zotero/content/tokenizer/${name}`)).json();
  const [tokenizerJson, tokenizerConfig] = await Promise.all([json("tokenizer.json"), json("tokenizer_config.json")]);
  return tokenCounter(tokenizerJson, tokenizerConfig);
}
