import { test } from "node:test";
import assert from "node:assert/strict";
import type { SavedSettings } from "@juena-zotero/client";
import { changedFields, formFromSettings, payloadFromForm, validateForm } from "./settingsForm.ts";

const SAVED: SavedSettings = {
  provider: "blablador",
  model: "alias-fast",
  base_url: "https://api.blablador.fz-juelich.de/v1",
  api_key_set: true,
  max_pages: 80,
  tavily_key_set: false,
};

test("form starts from saved settings with empty keys, and from defaults without them", () => {
  const form = formFromSettings(SAVED);
  assert.deepEqual(form, { api_key: "", base_url: SAVED.base_url, model: "alias-fast", max_pages: "80", tavily_api_key: "" });
  assert.deepEqual(formFromSettings(null), { api_key: "", base_url: "", model: "", max_pages: "50", tavily_api_key: "" });
});

test("payload keeps saved keys by leaving empty ones out", () => {
  const payload = payloadFromForm(formFromSettings(SAVED));
  assert.deepEqual(payload, { model: "alias-fast", base_url: SAVED.base_url, max_pages: 80 });
  assert.equal("api_key" in payload, false);
});

test("payload sends typed keys, trimmed", () => {
  const payload = payloadFromForm({ ...formFromSettings(SAVED), api_key: "  key-1\n", tavily_api_key: " tvly " });
  assert.equal(payload.api_key, "key-1");
  assert.equal(payload.tavily_api_key, "tvly");
});

test("page limit: a whole number, 0 for no limit; endpoint: an http(s) address", () => {
  const form = formFromSettings(SAVED);
  assert.deepEqual(validateForm(form), {});
  assert.deepEqual(validateForm({ ...form, max_pages: "0" }), {});
  assert.ok(validateForm({ ...form, max_pages: "-1" }).max_pages);
  assert.ok(validateForm({ ...form, max_pages: "ten" }).max_pages);
  assert.ok(validateForm({ ...form, base_url: "ftp://x" }).base_url);
  assert.deepEqual(validateForm({ ...form, base_url: "" }), {});
});

test("a typed key makes the form dirty", () => {
  const saved = formFromSettings(SAVED);
  assert.deepEqual(changedFields(saved, saved), []);
  assert.deepEqual(changedFields({ ...saved, api_key: "x" }, saved), ["api_key"]);
});
