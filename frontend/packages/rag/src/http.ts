// One JSON request to Blablador, with the retry behaviour of the OpenAI SDK that juena-rag uses:
// connection errors, 408, 409, 429 and 5xx are retried, honouring Retry-After, otherwise backing off
// min(0.5·2ⁿ, 8) s with jitter. Inside Zotero the engine passes its own fetch (one with network access).

export class APIError extends Error {
  readonly status: number | null;
  constructor(status: number | null, message: string) {
    super(status === null ? message : `Error code: ${status} - ${message}`);
    this.name = "APIError";
    this.status = status;
  }
}

export interface RequestOptions {
  fetch?: typeof fetch;
  apiKey: string;
  timeoutMs: number;
  maxRetries: number;
  signal?: AbortSignal;
}

const RETRYABLE = (status: number) => status === 408 || status === 409 || status === 429 || status >= 500;
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
    }, { once: true });
  });

function retryDelayMs(attempt: number, response?: Response): number {
  const header = response?.headers.get("retry-after");
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (ms > 0 && ms <= 60_000) return ms;
  }
  return Math.min(0.5 * 2 ** attempt, 8) * (1 - 0.25 * Math.random()) * 1000;
}

export async function postJson(url: string, body: unknown, options: RequestOptions): Promise<unknown> {
  const doFetch = options.fetch ?? fetch;
  for (let attempt = 0; ; attempt++) {
    const timeout = AbortSignal.timeout(options.timeoutMs);
    const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
    let response: Response | undefined;
    try {
      response = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${options.apiKey}` },
        body: JSON.stringify(body),
        signal,
      });
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (attempt >= options.maxRetries) {
        throw new APIError(null, timeout.aborted ? "Request timed out." : `Connection error. ${(error as Error)?.message ?? ""}`.trim());
      }
      await sleep(retryDelayMs(attempt), options.signal);
      continue;
    }
    if (response.ok) {
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        return text; // Blablador answers some errors with 200 and plain text.
      }
    }
    if (RETRYABLE(response.status) && attempt < options.maxRetries) {
      await sleep(retryDelayMs(attempt, response), options.signal);
      continue;
    }
    throw new APIError(response.status, (await response.text()).slice(0, 500));
  }
}
