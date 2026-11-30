// What the composer can offer (src/juena_for_zotero/api/options.py and agent/models.py's
// available_models): the Blablador models, marked with what Blablador lists right now, the
// thinking levels, and whether web search is set up.

import { BLABLADOR_BASE_URL, CATALOGUE, type ModelInfo, blabladorFetch } from "@juena-zotero/core";
import { levelsForUi } from "../agent/levels.ts";
import type { Settings } from "./settings.ts";

export interface ModelOption {
  id: string;
  label: string;
  context: number;
  vision: boolean;
  available: boolean;
}

export interface ChatOptions {
  provider: "blablador";
  default_model: string;
  models: ModelOption[];
  levels: ReturnType<typeof levelsForUi>;
  web_search: boolean;
}

const option = (m: ModelInfo, available: boolean): ModelOption => ({ id: m.id, label: m.label, context: m.context, vision: m.vision, available });

export class Options {
  private readonly settings: Settings;
  private readonly fetch: typeof fetch;
  private listed: { key: string; ids: Promise<Set<string> | null> } | null = null;

  constructor(settings: Settings, fetchImpl: typeof fetch) {
    this.settings = settings;
    this.fetch = fetchImpl;
    settings.onChange(() => (this.listed = null));
  }

  /** The model ids Blablador lists (asked once per key); null when it cannot be asked. */
  private async listedModels(apiKey: string | null): Promise<Set<string> | null> {
    if (!apiKey) return null;
    const key = `${apiKey.length}\u0000${apiKey.slice(-4)}`;
    if (this.listed?.key !== key) {
      const ids = (async () => {
        try {
          const response = await blabladorFetch(this.fetch)(`${BLABLADOR_BASE_URL}/models`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(10_000) });
          if (!response.ok) return null;
          return new Set((((await response.json()) as { data?: { id?: string }[] }).data ?? []).map((m) => m.id ?? ""));
        } catch {
          return null;
        }
      })();
      this.listed = { key, ids };
      // A failed listing is asked again next time.
      void ids.then((r) => r === null && this.listed?.ids === ids && (this.listed = null));
    }
    return this.listed.ids;
  }

  async options(): Promise<ChatOptions> {
    const v = await this.settings.values();
    const listed = await this.listedModels(v.api_key);
    return {
      provider: "blablador",
      default_model: v.model,
      // If Blablador cannot be asked, every model counts as available.
      models: CATALOGUE.map((m) => option(m, listed === null || listed.has(m.id))),
      levels: levelsForUi(),
      web_search: Boolean(v.tavily_key?.trim()),
    };
  }
}
