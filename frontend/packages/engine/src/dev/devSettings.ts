// Dev builds only: the Blablador key and endpoint from juena-zotero/.env, for the probes (read
// by code, never logged), and where the local test data lives (juena-zotero/.data).

import { BLABLADOR_BASE_URL, type ModelSettings, blabladorFetch } from "@juena-zotero/core";

declare const __JUENA_DEV_ENV_FILE__: string;
declare const __JUENA_DEV_DATA_DIR__: string;

export async function devSettings(fetchImpl?: typeof fetch): Promise<ModelSettings> {
  if (!__JUENA_DEV_ENV_FILE__) throw new Error("dev settings exist in dev builds only");
  const vars: Record<string, string> = {};
  for (const line of (await IOUtils.readUTF8(__JUENA_DEV_ENV_FILE__)).split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) vars[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  if (!vars.BLABLADOR_API_KEY) throw new Error("no BLABLADOR_API_KEY in juena-zotero/.env");
  // The endpoint is not configurable, here either: always the official one, through the pinned fetch.
  return { apiKey: vars.BLABLADOR_API_KEY, baseURL: BLABLADOR_BASE_URL, fetch: fetchImpl && blabladorFetch(fetchImpl) };
}

/** juena-zotero/.data/parity: the parity data (cached extractions, chunks, vectors). */
export const parityDir = (...parts: string[]) => PathUtils.join(__JUENA_DEV_DATA_DIR__, "parity", ...parts);
