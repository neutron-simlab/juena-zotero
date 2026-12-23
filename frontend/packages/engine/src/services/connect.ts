// Connecting Blablador without pasting a key (juena-chatbot's blablador_connect): JüNA asks
// Blablador's token service for a key, the user approves it in the browser, and the engine collects
// and saves it. The engine does the waiting, so closing the Settings window loses nothing. The flow:
// https://helmholtzai-fzj.github.io/blablador-token-generator/app-integration/

import { ServiceError } from "./errors.ts";

export const TOKEN_SERVICE_URL = "https://token.blablador.fz-juelich.de";
const REQUESTS_URL = `${TOKEN_SERVICE_URL}/api/v1/key-requests`;

export type ConnectionState =
  /** Nothing is open; `ok` and `message` say how the last request ended. */
  | { step: "idle"; ok?: boolean; message?: string }
  | { step: "waiting"; user_code: string; approve_url: string };

/** The service's answer to a new request. `request_id` is the secret that collects the key. */
interface KeyRequest {
  request_id: string;
  user_code: string;
  approve_url: string;
  interval: number;
  expires_in: number;
}

interface ConnectionOptions {
  fetch: typeof fetch;
  save(key: string): Promise<void>;
  /** Names the key, so the user can tell their computers' keys apart. */
  device: string;
  sleep?(ms: number): Promise<void>;
  now?(): number;
}

const failed = (message: string): ConnectionState => ({ step: "idle", ok: false, message });
const EXPIRED = failed("This request has expired. Please connect again.");
const REFUSED = failed("Blablador refused the connection. Please connect again.");

function isKeyRequest(body: any): body is KeyRequest {
  return (
    /^[A-Z2-9]{4}-[A-Z2-9]{4}$/.test(body?.user_code) &&
    body.approve_url === `${TOKEN_SERVICE_URL}/key-requests/${body.user_code}` &&
    typeof body.request_id === "string" && body.request_id !== "" &&
    [body.interval, body.expires_in].every((n) => Number.isInteger(n) && n > 0)
  );
}

export class BlabladorConnection {
  state: ConnectionState = { step: "idle" };
  private readonly options: ConnectionOptions;
  /** The request being waited for; a cancelled or replaced one stops when it sees another here. */
  private current: KeyRequest | null = null;

  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  private post(path: "" | "/poll", body: unknown): Promise<Response> {
    return this.options.fetch(REQUESTS_URL + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.timeout(10_000),
    });
  }

  /** Ask for a key. The user then compares the code and approves at `approve_url`. */
  async start(): Promise<ConnectionState> {
    this.cancel();
    let request: unknown = null;
    try {
      const response = await this.post("", {
        name: `JüNA-Zotero (${this.options.device})`, description: "Kept in Zotero's password store on this computer.", days: 365,
      });
      if (response.status === 429) throw new ServiceError(429, "Too many connection requests. Try again in a minute.");
      if (response.ok) request = await response.json();
    } catch (error) {
      if (error instanceof ServiceError) throw error;
    }
    if (!isKeyRequest(request)) throw new ServiceError(502, "Cannot connect to Blablador. Try again, or paste a key below.");
    this.current = request;
    this.state = { step: "waiting", user_code: request.user_code, approve_url: request.approve_url };
    void this.collect(request);
    return this.state;
  }

  /** Stop waiting. Blablador revokes a key that was approved but never collected. */
  cancel(): void {
    this.current = null;
    this.state = { step: "idle" };
  }

  private async collect(request: KeyRequest): Promise<void> {
    const { now = Date.now, sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)) } = this.options;
    const deadline = now() + request.expires_in * 1000;
    let interval = request.interval;
    let end: ConnectionState | null = null;
    while (!end) {
      await sleep(interval * 1000);
      if (this.current !== request) return;
      if (now() >= deadline) {
        end = EXPIRED;
        break;
      }
      let response: Response;
      let body: { status?: string; token?: unknown };
      try {
        response = await this.post("/poll", { request_id: request.request_id });
        body = response.ok ? await response.json() : {};
      } catch {
        continue; // offline for a moment: the request stays open at Blablador
      }
      if (this.current !== request) return;
      if (response.status === 429) interval = Math.max(Math.min(60, interval * 2), Number(response.headers.get("Retry-After")) || 0);
      else if (response.status >= 500 || body.status === "pending") continue;
      else if (body.status === "denied") end = failed("The approval was declined. You can try again.");
      else if (body.status === "expired") end = EXPIRED;
      else if (body.status === "approved" && typeof body.token === "string" && /^[!-~]{1,4096}$/.test(body.token)) end = await this.keep(body.token);
      else end = REFUSED;
    }
    if (this.current !== request) return;
    this.current = null;
    this.state = end;
  }

  /** The service hands a key out only once, so it is saved before anything else. */
  private async keep(key: string): Promise<ConnectionState> {
    try {
      await this.options.save(key);
      return { step: "idle", ok: true, message: "Blablador is connected. You can start chatting." };
    } catch (error) {
      return failed(`Zotero's password store did not take the key: ${(error as Error)?.message ?? error}. Please connect again.`);
    }
  }
}

/** This computer's name, without its network's domain. */
export function deviceName(): string {
  return String((globalThis as any).Services?.dns?.myHostName ?? "").split(".")[0] || "this computer";
}
