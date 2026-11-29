// JüNA's settings inside Zotero (replacing the Python setup routes and .env): the Blablador endpoint,
// the default model and the page limit are Zotero prefs; the Blablador and Tavily keys are kept in
// Firefox's login manager (encrypted with the user's primary password when they set one) and read
// only when first needed. Nothing else is configured: no database, no Zotero connection.

import { BLABLADOR_BASE_URL, DEFAULT_MODEL } from "@juena-zotero/core";
import { invalid } from "./errors.ts";

export const PREF_PREFIX = "extensions.juena-zotero.";
export const DEFAULT_MAX_PAGES = 50;

export interface PrefStore {
  get(name: string): unknown;
  set(name: string, value: string | number | boolean): void;
}

export interface SecretStore {
  get(name: SecretName): Promise<string | null>;
  /** Null removes it. */
  set(name: SecretName, value: string | null): Promise<void>;
}

export type SecretName = "blablador" | "tavily";

export interface SettingsValues {
  model: string;
  base_url: string;
  max_pages: number;
  api_key: string | null;
  tavily_key: string | null;
}

/** What the panel may read: secrets only as set or not. */
export interface PublicSettings {
  provider: "blablador";
  model: string;
  base_url: string;
  api_key_set: boolean;
  max_pages: number;
  tavily_key_set: boolean;
}

/** The Settings form. An omitted or empty secret keeps the saved one. */
export interface SettingsPayload {
  model?: string;
  base_url?: string;
  max_pages?: number;
  api_key?: string | null;
  tavily_api_key?: string | null;
}

export interface SettingsStatus {
  /** "setup" until a Blablador key is saved. */
  mode: "setup" | "ready";
  problems: string[];
  settings: PublicSettings;
}

export class Settings {
  private readonly prefs: PrefStore;
  private readonly secrets: SecretStore;
  private cache: Promise<SettingsValues> | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(prefs: PrefStore, secrets: SecretStore) {
    this.prefs = prefs;
    this.secrets = secrets;
  }

  private pref(name: string, fallback: string): string {
    const value = this.prefs.get(PREF_PREFIX + name);
    return typeof value === "string" && value.trim() ? value.trim() : fallback;
  }

  /** The current values (the keys read once, then kept until a save). */
  values(): Promise<SettingsValues> {
    this.cache ??= (async () => {
      const maxPages = Number(this.prefs.get(`${PREF_PREFIX}maxPages`));
      return {
        model: this.pref("defaultModel", DEFAULT_MODEL),
        base_url: this.pref("baseURL", BLABLADOR_BASE_URL).replace(/\/+$/, ""),
        max_pages: Number.isInteger(maxPages) && maxPages >= 0 ? maxPages : DEFAULT_MAX_PAGES,
        api_key: await this.secrets.get("blablador"),
        tavily_key: await this.secrets.get("tavily"),
      };
    })();
    return this.cache;
  }

  async status(): Promise<SettingsStatus> {
    const v = await this.values();
    const problems = v.api_key ? [] : ["No API key for blablador yet."];
    return {
      mode: problems.length ? "setup" : "ready",
      problems,
      settings: { provider: "blablador", model: v.model, base_url: v.base_url, api_key_set: Boolean(v.api_key), max_pages: v.max_pages, tavily_key_set: Boolean(v.tavily_key) },
    };
  }

  /** Save the form; everything built from the settings is rebuilt on its next use. */
  async save(payload: SettingsPayload): Promise<void> {
    const { model, baseUrl, maxPages } = checked(payload);
    // "defaultModel": the composer keeps the user's last choice under "model".
    if (model !== undefined) this.prefs.set(`${PREF_PREFIX}defaultModel`, model);
    if (baseUrl !== undefined) this.prefs.set(`${PREF_PREFIX}baseURL`, baseUrl);
    if (maxPages !== undefined) this.prefs.set(`${PREF_PREFIX}maxPages`, maxPages);
    if (payload.api_key?.trim()) await this.secrets.set("blablador", payload.api_key.trim());
    if (payload.tavily_api_key?.trim()) await this.secrets.set("tavily", payload.tavily_api_key.trim());
    this.cache = null;
    for (const listener of this.listeners) listener();
  }

  /** The form's values on top of the saved ones, for a connection test (nothing is saved). */
  async resolve(payload: SettingsPayload): Promise<SettingsValues> {
    const saved = await this.values();
    const { model, baseUrl, maxPages } = checked(payload);
    return {
      model: model ?? saved.model,
      base_url: baseUrl === undefined ? saved.base_url : (baseUrl || BLABLADOR_BASE_URL).replace(/\/+$/, ""),
      max_pages: maxPages ?? saved.max_pages,
      api_key: payload.api_key?.trim() || saved.api_key,
      tavily_key: payload.tavily_api_key?.trim() || saved.tavily_key,
    };
  }

  /** Called after every save. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

function checked(payload: SettingsPayload) {
  const model = payload.model === undefined ? undefined : payload.model.trim();
  const baseUrl = payload.base_url === undefined ? undefined : payload.base_url.trim().replace(/\/+$/, "");
  if (baseUrl && !/^https?:\/\/[^\s/]+/i.test(baseUrl)) throw invalid("The endpoint must be an http(s) address.");
  const maxPages = payload.max_pages;
  if (maxPages !== undefined && (!Number.isInteger(maxPages) || maxPages < 0)) throw invalid("The page limit must be a whole number, 0 for no limit.");
  return { model, baseUrl, maxPages };
}

/** Try the key and endpoint: does /models answer, and does it offer the chosen model? */
export async function checkModel(values: SettingsValues, fetchImpl: typeof fetch): Promise<{ ok: boolean; message: string }> {
  if (!values.api_key) return { ok: false, message: "Enter an API key first." };
  let response: Response;
  try {
    response = await fetchImpl(`${values.base_url}/models`, { headers: { Authorization: `Bearer ${values.api_key}` }, signal: AbortSignal.timeout(10_000) });
  } catch (error) {
    return { ok: false, message: `Cannot reach ${values.base_url}: ${(error as Error)?.name ?? "error"}` };
  }
  if (response.status === 401 || response.status === 403) return { ok: false, message: "The API key was rejected." };
  if (!response.ok) return { ok: false, message: `${values.base_url} answered HTTP ${response.status}.` };
  const models = (((await response.json()) as { data?: { id?: string }[] }).data ?? []).map((m) => m.id).filter(Boolean) as string[];
  if (values.model && !models.includes(values.model)) {
    return { ok: false, message: `The key works, but model ${JSON.stringify(values.model)} is not offered. Available: ${models.slice(0, 12).join(", ")}` };
  }
  return { ok: true, message: `The key works; ${models.length} models available.` };
}

/** Zotero's prefs, under their full names. */
export function zoteroPrefs(Zotero: any): PrefStore {
  return {
    get: (name) => Zotero.Prefs.get(name, true),
    set: (name, value) => Zotero.Prefs.set(name, value, true),
  };
}

/** Firefox's login manager: one login per key, under JüNA's own origin (`realmPrefix`: tests only). */
export function loginManagerSecrets(realmPrefix = "JüNA"): SecretStore {
  const g = globalThis as any;
  const origin = "chrome://juena-zotero";
  const realm = (name: SecretName) => `${realmPrefix} ${name === "blablador" ? "Blablador" : "Tavily"} API key`;
  const LoginInfo = g.Components.Constructor("@mozilla.org/login-manager/loginInfo;1", g.Components.interfaces.nsILoginInfo, "init");
  const find = async (name: SecretName) => ((await g.Services.logins.searchLoginsAsync({ origin, httpRealm: realm(name) })) as any[])[0] ?? null;
  return {
    async get(name) {
      return (await find(name))?.password || null;
    },
    async set(name, value) {
      const old = await find(name);
      if (!value) {
        if (old) g.Services.logins.removeLogin(old);
        return;
      }
      const login = new LoginInfo(origin, null, realm(name), "api-key", value, "", "");
      if (old) g.Services.logins.modifyLogin(old, login);
      else await g.Services.logins.addLoginAsync(login);
    },
  };
}
