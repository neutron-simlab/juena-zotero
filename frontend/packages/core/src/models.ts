// juena-core's build_chat_model and juena_for_zotero.agent.models: the Blablador models and how each
// one's reasoning is switched for a thinking level.

import type { CallbackManagerForLLMRun } from "@langchain/core/callbacks/manager";
import type { BaseMessage, MessageContent } from "@langchain/core/messages";
import { ChatOpenAI, ChatOpenAICompletions } from "@langchain/openai";

export const BLABLADOR_BASE_URL = "https://api.blablador.fz-juelich.de/v1";
export const DEFAULT_MODEL = "deepseek-v4.1-flash-at-hzdr";

/**
 * The fetch every Blablador request goes through (models, chat, embeddings, reranking): it reaches
 * the official endpoint and nothing else, and refuses redirects, which could hand a request carrying
 * the API key to another host.
 */
export function blabladorFetch(fetchImpl: typeof fetch = fetch): typeof fetch {
  return (input, init) => {
    const url = typeof input === "string" ? input : "href" in input ? input.href : input.url;
    if (!url.startsWith(`${BLABLADOR_BASE_URL}/`)) {
      return Promise.reject(new TypeError(`Refused: JüNA sends requests only to ${BLABLADOR_BASE_URL}.`));
    }
    return fetchImpl(input, { ...init, redirect: "error" });
  };
}

/** How a model's reasoning is switched: a chat-template flag, `reasoning_effort`, or not at all. */
export type ReasoningSwitch = "thinking" | "enable_thinking" | "effort" | null;

export interface ModelInfo {
  id: string;
  label: string;
  /** Context window in tokens. */
  context: number;
  /** Whether the model accepts images. */
  vision: boolean;
  reasoning: ReasoningSwitch;
}

/** The models JüNA offers, in this order: the default, then the four best for this work. */
export const CATALOGUE: readonly ModelInfo[] = [
  { id: DEFAULT_MODEL, label: "DeepSeek V4.1 Flash (HZDR)", context: 900_000, vision: true, reasoning: "thinking" },
  { id: "alias-kimi-k3-1m", label: "Kimi K3.1 Pro", context: 1_048_576, vision: true, reasoning: "thinking" },
  // Not alias-qwen3.8-flash-next: that name reaches a build with only 262,144 tokens of context.
  { id: "alias-qwen3.8-flash-next-940k", label: "Qwen3.8 Flash Next", context: 940_000, vision: true, reasoning: "enable_thinking" },
  { id: "alias-huge", label: "MiMo V2.6 Pro (slow, thorough)", context: 1_048_576, vision: true, reasoning: "enable_thinking" },
  { id: "alias-glimmer", label: "Muse Glimmer 1.5 30B", context: 262_144, vision: true, reasoning: "effort" },
];

/** The default model's twin at Jülich, where the other models run too. Not offered: it only stands in. */
const TWIN: ModelInfo = { id: "alias-deepseek-v41-flash-booster", label: "DeepSeek V4.1 Flash (JUWELS)", context: 1_048_576, vision: true, reasoning: "thinking" };

/** The model that answers when this one cannot. It runs at the other computing centre, so an outage at one is not the end. */
export const backupFor = (id: string): ModelInfo => (id === DEFAULT_MODEL ? TWIN : CATALOGUE[0]!);

/** Older Zotero preferences and paused runs can still name a model by its previous id. */
const RENAMED: Record<string, string> = { "alias-fast": "alias-glimmer", "alias-qwen3.8-flash-next": "alias-qwen3.8-flash-next-940k" };

export function currentModelId(id: string): string {
  return RENAMED[id] ?? id;
}

export type Level = "quick" | "balanced" | "deep";

export const findModel = (id: string | null | undefined) => [...CATALOGUE, TWIN].find((m) => m.id === id);

/**
 * The request-body fields that set a model's reasoning for a level. Blablador (vLLM) reads them from
 * the body; ChatOpenAI cannot add body fields per call, so each combination gets its own instance.
 * `reasoning=` is never used: it would switch to the Responses API, which Blablador does not serve.
 */
export function reasoningFields(model: ModelInfo | undefined, level: Level): Record<string, unknown> {
  if (!model?.reasoning) return {};
  const on = level !== "quick";
  if (model.reasoning === "effort") return { reasoning_effort: { quick: "low", balanced: "medium", deep: "high" }[level] };
  return { chat_template_kwargs: { [model.reasoning]: on } };
}

export interface ModelSettings {
  apiKey: string;
  /** Always BLABLADOR_BASE_URL: the endpoint is not a setting. */
  baseURL: string;
  /** The fetch to use (inside Zotero: the engine's, which has network access). */
  fetch?: typeof fetch;
}

/** juena-core's settings for every chat model (reasoning tokens count against max_tokens). */
export const MAX_TOKENS = 16_384;
export const TIMEOUT_MS = 120_000;
export const MAX_RETRIES = 2;

/** LangChain's own count when tiktoken is unavailable: characters / 4. */
function approximateTokens(content: MessageContent): number {
  const text = typeof content === "string"
    ? content
    : content.map((block) => (typeof block === "string" ? block : block.type === "text" && "text" in block ? String(block.text) : "")).join("");
  return Math.ceil(text.length / 4);
}

/**
 * The Chat Completions client (the only API Blablador serves). It counts tokens approximately, and
 * keeps a model's reasoning between tool calls (juena-core's ReasoningChatOpenAI): without its
 * earlier thoughts, a thinking model starts its thinking over at every step. Blablador's servers
 * name the field `reasoning_content` or `reasoning`; LangChain reads only the first and sends
 * neither back. It is kept in `additional_kwargs.reasoning_content`, LangChain's place for it, and
 * sent back as `reasoning`, the name every Blablador model reads.
 */
class BlabladorCompletions extends ChatOpenAICompletions {
  override async getNumTokens(content: MessageContent): Promise<number> {
    return approximateTokens(content);
  }

  protected override _convertCompletionsDeltaToBaseMessageChunk(
    delta: Record<string, any>,
    ...rest: [rawResponse: any, defaultRole?: any]
  ) {
    return super._convertCompletionsDeltaToBaseMessageChunk({ ...delta, reasoning_content: delta.reasoning_content || delta.reasoning }, ...rest);
  }

  /** Every request streams (buildChatModel), so all of them pass here, where the messages are still LangChain's. */
  override async *_streamResponseChunks(messages: BaseMessage[], options: this["ParsedCallOptions"], runManager?: CallbackManagerForLLMRun) {
    const earlierReasoning = messages.map((message) => message.additional_kwargs.reasoning_content);
    for await (const chunk of super._streamResponseChunks(messages, { ...options, earlierReasoning }, runManager)) {
      // LangChain keeps why a reply ended, and its model, off a message it streams. The model is the
      // name that was asked for: Blablador answers under names of its own.
      const { finish_reason } = chunk.generationInfo ?? {};
      if (finish_reason) chunk.message.response_metadata = { ...chunk.message.response_metadata, finish_reason, model_name: this.model };
      yield chunk;
    }
  }

  /** `request.messages` has one entry per LangChain message, in order. */
  override completionWithRetry(request: any, { earlierReasoning = [], ...options }: any = {}): Promise<any> {
    const messages = request.messages.map((message: object, i: number) => (earlierReasoning[i] ? { ...message, reasoning: earlierReasoning[i] } : message));
    return super.completionWithRetry({ ...request, messages }, options);
  }
}

/**
 * ChatOpenAI for Blablador, counting tokens as LangChain does when tiktoken is unavailable
 * (characters / 4). LangChain otherwise downloads tiktoken's vocabulary from tiktoken.pages.dev on
 * first use, retrying with backoff for minutes when it cannot. Inside Zotero's engine window there
 * is no network for that, so every invoke() of a streaming model (which estimates its usage after
 * the stream) waited on the download; and Blablador's models do not use OpenAI's tokenizer anyway.
 * ChatOpenAI hands calls to an inner Chat Completions client, so both count this way.
 */
export class BlabladorChatModel extends ChatOpenAI {
  constructor(fields: ConstructorParameters<typeof ChatOpenAI>[0]) {
    super({ ...fields, completions: new BlabladorCompletions(fields) } as ConstructorParameters<typeof ChatOpenAI>[0]);
  }
  override async getNumTokens(content: MessageContent): Promise<number> {
    return approximateTokens(content);
  }
}

/** A failed request the same model may well answer a second later: a server error or a lost connection. */
export function isHiccup(error: unknown): boolean {
  const { name = "", status } = (error ?? {}) as { name?: string; status?: number };
  return !["AbortError", "TimeoutError", "ContextOverflowError"].includes(name) && (status === undefined || status >= 500);
}

const cache = new Map<string, ChatOpenAI>();

/** One chat model per (settings, model, level); rebuilt when the settings change. */
export function buildChatModel(settings: ModelSettings, modelId: string, level: Level, temperature = 0.1): ChatOpenAI {
  modelId = currentModelId(modelId);
  const key = JSON.stringify([settings.baseURL, settings.apiKey.length, settings.apiKey.slice(-4), modelId, level, temperature]);
  let model = cache.get(key);
  if (!model) {
    model = new BlabladorChatModel({
      model: modelId,
      apiKey: settings.apiKey,
      // The OpenAI SDK refuses browser-like hosts; the engine is privileged code holding the user's
      // own key, not a web page.
      configuration: { baseURL: settings.baseURL, dangerouslyAllowBrowser: true, ...(settings.fetch ? { fetch: settings.fetch } : {}) },
      maxTokens: MAX_TOKENS,
      timeout: TIMEOUT_MS,
      maxRetries: MAX_RETRIES,
      // LangChain would also wait out a model's block (up to 60 s) and ask it again.
      onFailedAttempt: (error) => {
        if (!isHiccup(error)) throw error;
      },
      streaming: true,
      temperature,
      modelKwargs: reasoningFields(findModel(modelId), level),
    });
    cache.set(key, model);
  }
  return model;
}

/** Drop every cached model (the key, endpoint or catalogue changed). */
export function forgetChatModels(): void {
  cache.clear();
}
