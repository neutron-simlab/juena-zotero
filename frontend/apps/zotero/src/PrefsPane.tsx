// Zotero → Settings → JüNA: the chat's defaults, and JüNA's settings (the Blablador key, endpoint
// and default model, the page limit, web search), which the engine keeps.

import { useState } from "react";
import { DEFAULT_LEVELS, isLevel, useChatOptions } from "@juena-zotero/chat";
import { SettingsPanel } from "@juena-zotero/settings";
import { useEngine } from "./engine.tsx";
import { zoteroPrefs } from "./store.ts";
import { openExternal } from "./zotero.ts";

export function PrefsPane() {
  const { client, state, recheck } = useEngine();
  // The models are known as soon as the engine runs (before a key is saved); read again after a save.
  const [saves, setSaves] = useState(0);
  const options = useChatOptions(client, state?.kind === "status", saves);
  const [level, setLevel] = useState(() => {
    const saved = zoteroPrefs.get("level");
    return isLevel(saved) ? saved : "balanced";
  });
  const [web, setWeb] = useState(() => zoteroPrefs.get("web") === "1");
  const [language, setLanguage] = useState(() => zoteroPrefs.get("translateTo") ?? "English");

  const unavailable =
    state?.kind === "failed"
      ? `JüNA could not start: ${state.message} Restarting Zotero usually helps.`
      : state?.kind === "starting"
        ? "JüNA is starting…"
        : null;

  const defaults = (
    <section className="card">
      <div className="card-head">
        <h3>Chat defaults</h3>
        <span className="muted small">Used when a chat opens; change them per message in the chat.</span>
      </div>
      <div className="field">
        <span className="field-label" id="jz-pref-level-label">
          Thinking level
        </span>
        <div className="jz-levels-pref" role="radiogroup" aria-labelledby="jz-pref-level-label">
          {(options?.levels?.length ? options.levels : DEFAULT_LEVELS).map((l) => (
            <label key={l.id} className="jz-radio" title={l.hint}>
              <input
                type="radio"
                name="jz-level"
                checked={level === l.id}
                onChange={() => {
                  setLevel(l.id);
                  zoteroPrefs.set("level", l.id);
                }}
              />
              <span>
                <strong>{l.label}</strong> <span className="muted">{l.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </div>
      <label className="jz-radio">
        <input
          type="checkbox"
          checked={web}
          disabled={!options?.web_search}
          onChange={(e) => {
            setWeb(e.target.checked);
            zoteroPrefs.set("web", e.target.checked ? "1" : "0");
          }}
        />
        <span>
          Search the web when the library falls short{" "}
          <span className="muted">{options?.web_search ? "(Balanced and Deep)" : "(add a Tavily key below first)"}</span>
        </span>
      </label>
      <label className="field jz-language">
        <span className="field-label">Translate selections into</span>
        <input
          type="text"
          value={language}
          placeholder="English"
          onChange={(e) => {
            setLanguage(e.target.value);
            zoteroPrefs.set("translateTo", e.target.value.trim() || "English");
          }}
        />
      </label>
      <p className="hint">
        Select text in a PDF for <strong>Ask JüNA</strong>, <strong>Explain</strong>, <strong>Define</strong> and{" "}
        <strong>Translate</strong>. Open the JüNA window from <strong>Tools → JüNA</strong>. To see which papers are indexed, turn on the{" "}
        <strong>JüNA</strong> column in the item list's column menu (● indexed, ○ not yet, ⏭ too long).
      </p>
    </section>
  );

  return (
    <div className="jz-prefs jz-zotero jz-settings">
      <SettingsPanel
        client={client}
        status={state?.kind === "status" ? state.status : null}
        unavailable={unavailable}
        onSaved={() => {
          recheck();
          setSaves((n) => n + 1);
        }}
        openLink={openExternal}
        models={options?.models}
        before={defaults}
      />
    </div>
  );
}
