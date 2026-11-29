// Dev builds only: the Blablador key and endpoint from juena-for-zotero/.env, for the probes (read
// by code, never logged), and where the local test data lives (juena-for-zotero/.data).

import { BLABLADOR_BASE_URL, type ModelSettings } from "@juena-zotero/core";

declare const __JUENA_DEV_ENV_FILE__: string;
declare const __JUENA_DEV_DATA_DIR__: string;

export async function devSettings(fetchImpl?: typeof fetch): Promise<ModelSettings> {
  if (!__JUENA_DEV_ENV_FILE__) throw new Error("dev settings exist in dev builds only");
  const vars: Record<string, string> = {};
  for (const line of (await IOUtils.readUTF8(__JUENA_DEV_ENV_FILE__)).split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (m) vars[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  if (!vars.BLABLADOR_API_KEY) throw new Error("no BLABLADOR_API_KEY in juena-for-zotero/.env");
  return { apiKey: vars.BLABLADOR_API_KEY, baseURL: (vars.BLABLADOR_BASE_URL || BLABLADOR_BASE_URL).replace(/\/$/, ""), fetch: fetchImpl };
}

/** juena-for-zotero/.data/parity: the parity data (cached extractions, chunks, vectors). */
export const parityDir = (...parts: string[]) => PathUtils.join(__JUENA_DEV_DATA_DIR__, "parity", ...parts);
