// The Settings form's values and how they become a request body. No runtime imports, so `node --test` can load it.
import type { SavedSettings, SettingsPayload } from "@juena-zotero/client";

export interface SettingsForm {
  api_key: string;
  base_url: string;
  model: string;
  max_pages: string;
  tavily_api_key: string;
}

export type FormField = keyof SettingsForm;
export type Section = "model" | "indexing" | "web";

export const SECTION_FIELDS: Record<Section, FormField[]> = {
  model: ["api_key", "base_url", "model"],
  indexing: ["max_pages"],
  web: ["tavily_api_key"],
};

/** The only provider: Helmholtz Blablador. */
export const PROVIDER = "blablador";

/** The page limit when none is saved. */
export const DEFAULT_MAX_PAGES = 50;

/** The keys: typed only to change them, never shown, cleared after a save. */
export const SECRET_FIELDS: FormField[] = ["api_key", "tavily_api_key"];

/** Start from what is saved. Key fields start empty: the engine never sends them back. */
export function formFromSettings(s: SavedSettings | null): SettingsForm {
  return {
    api_key: "",
    base_url: s?.base_url ?? "",
    model: s?.model ?? "",
    max_pages: String(s?.max_pages ?? DEFAULT_MAX_PAGES),
    tavily_api_key: "",
  };
}

/** Per-field problems that stop a save or a test. */
export function validateForm(form: SettingsForm): Partial<Record<FormField, string>> {
  const errors: Partial<Record<FormField, string>> = {};
  if (!/^\d+$/.test(form.max_pages.trim())) errors.max_pages = "A whole number of pages, 0 for no limit";
  const url = form.base_url.trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) errors.base_url = "An http(s) address";
  return errors;
}

/** The request body. Empty keys are left out so the saved ones are kept. */
export function payloadFromForm(form: SettingsForm): SettingsPayload {
  const payload: SettingsPayload = {
    model: form.model.trim(),
    base_url: form.base_url.trim(),
    max_pages: Number(form.max_pages.trim()),
  };
  if (form.api_key.trim() !== "") payload.api_key = form.api_key.trim(); // pasted keys often carry a newline
  if (form.tavily_api_key.trim() !== "") payload.tavily_api_key = form.tavily_api_key.trim();
  return payload;
}

/** Fields whose value differs from the saved form; a typed key always counts. */
export function changedFields(form: SettingsForm, saved: SettingsForm): FormField[] {
  return (Object.keys(form) as FormField[]).filter((k) => form[k] !== saved[k]);
}
