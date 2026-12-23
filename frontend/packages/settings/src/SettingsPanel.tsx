// JüNA's settings: the Blablador connection and default model, the page limit for indexing, and
// web search. Renders a scrolling body and a footer with Save; the host gives the frame (Zotero's
// Settings → JüNA pane). Saving takes effect at once: there is nothing to restart.

import { useId, useState, type ReactNode } from "react";
import { describeError, type Client, type ModelInfo, type SetupStatus } from "@juena-zotero/client";
import { ConnectBlablador, type ConnectClient } from "./ConnectBlablador.tsx";
import {
  SECRET_FIELDS,
  SECTION_FIELDS,
  changedFields,
  formFromSettings,
  payloadFromForm,
  validateForm,
  type FormField,
  type Section,
  type SettingsForm,
} from "./settingsForm.ts";

export interface SettingsPanelProps {
  client: Pick<Client, "saveSettings" | "testSettings"> & ConnectClient;
  /** The saved settings; null while they load. */
  status: SetupStatus | null;
  /** Shown instead of the form when the engine is not running. */
  unavailable?: string | null;
  /** Called after a save, so the host can refresh what depends on the settings. */
  onSaved?: () => void;
  /** Opens a web address in the system browser. */
  openLink: (url: string) => void;
  /** The models JüNA offers; the one picked is the default. */
  models?: ModelInfo[];
  /** Shown above the settings (the plugin's own options). */
  before?: ReactNode;
}

interface Result {
  pending?: boolean;
  ok?: boolean;
  message?: string;
}

const formatContext = (tokens: number) =>
  tokens >= 1_000_000 ? `${Math.round(tokens / 100_000) / 10}M`.replace(".0M", "M") : `${Math.round(tokens / 1000)}k`;

export function SettingsPanel(props: SettingsPanelProps) {
  const { status, client } = props;
  const [initial] = useState(() => formFromSettings(status?.settings ?? null));
  const [saved, setSaved] = useState<SettingsForm>(initial);
  const [form, setForm] = useState<SettingsForm>(initial);
  // The status often arrives after the first render, while the form is still hidden: take the saved
  // values then, once. Nothing can have been typed before it shows.
  const [loaded, setLoaded] = useState(status?.settings != null);
  if (!loaded && status?.settings) {
    const fresh = formFromSettings(status.settings);
    setLoaded(true);
    setSaved(fresh);
    setForm(fresh);
  }
  const [results, setResults] = useState<Partial<Record<Section, Result>>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [savedNotice, setSavedNotice] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const hintId = useId();
  const hint = (name: string) => `${hintId}-${name}`;

  const errors = validateForm(form);
  const hasErrors = Object.keys(errors).length > 0;
  const dirty = changedFields(form, saved).length > 0;
  const busy = saving || Object.values(results).some((r) => r?.pending);
  const usable = status !== null && !props.unavailable;

  const set = (field: FormField, value: string) => {
    setForm((f) => ({ ...f, [field]: value }));
    const section = (Object.keys(SECTION_FIELDS) as Section[]).find((s) => SECTION_FIELDS[s].includes(field));
    if (section) setResults((r) => ({ ...r, [section]: undefined }));
    setSaveError(null);
    setSavedNotice(false);
  };

  const testModel = async () => {
    if (SECTION_FIELDS.model.some((f) => errors[f])) {
      setShowErrors(true);
      return;
    }
    setResults((r) => ({ ...r, model: { pending: true } }));
    try {
      const res = await client.testSettings(payloadFromForm(form));
      setResults((r) => ({ ...r, model: { ok: res.ok, message: res.message } }));
    } catch (err) {
      setResults((r) => ({ ...r, model: { ok: false, message: describeError(err) } }));
    }
  };

  const save = async () => {
    if (hasErrors) {
      setShowErrors(true);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      await client.saveSettings(payloadFromForm(form));
      const cleared = { ...form };
      for (const secret of SECRET_FIELDS) cleared[secret] = "";
      setForm(cleared);
      setSaved(cleared);
      setSavedNotice(true);
      props.onSaved?.();
    } catch (err) {
      setSaveError(describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const field = (name: FormField, label: string, opts: FieldOpts = {}) => (
    <Field
      name={name}
      label={label}
      value={form[name]}
      onChange={(v) => set(name, v)}
      error={showErrors || form[name] !== saved[name] ? errors[name] : undefined}
      disabled={busy}
      {...opts}
    />
  );

  const settings = status?.settings;
  const models = props.models ?? [];

  return (
    <>
      <div className="settings-body">
        {props.before}
        {props.unavailable && <div className="notice bad">{props.unavailable}</div>}
        {!props.unavailable && status === null && <div className="notice info">Loading…</div>}
        {status?.mode === "setup" && status.problems.length > 0 && (
          <div className="notice warn">
            <strong>Setup needed.</strong> Chat and indexing stay off until these are fixed:
            <ul>
              {status.problems.map((p, i) => (
                <li key={i}>{p}</li>
              ))}
            </ul>
          </div>
        )}

        {usable && (
          <form
            id="jz-settings-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            autoComplete="off"
          >
            <Card
              title="Language model"
              subtitle="Helmholtz Blablador"
              result={results.model}
              onTest={testModel}
              busy={busy}
              footer={
                <p className="hint" id={hint("api_key")}>
                  Connect Blablador gets a key for this computer, which you approve in your browser. You can also create one at
                  token.blablador.fz-juelich.de and paste it here. It stays in Zotero's password store and is valid for at most
                  a year.
                </p>
              }
            >
              <ConnectBlablador
                client={client}
                connected={status?.settings.api_key_set ?? false}
                openLink={props.openLink}
                onConnected={() => props.onSaved?.()}
              />
              {field("api_key", "Blablador API key", {
                type: "password",
                placeholder: settings?.api_key_set ? "saved — leave empty to keep" : "Not set",
                describedBy: hint("api_key"),
              })}
              {models.length > 0 && (
                <fieldset className="jz-models" disabled={busy} aria-describedby={hint("model")}>
                  <legend className="field-label">Models</legend>
                  <p className="hint" id={hint("model")}>
                    The chat offers these; the one you pick here is the default for new messages.
                  </p>
                  {models.map((m) => (
                    <label key={m.id} className={`jz-model${m.available ? "" : " unavailable"}`}>
                      <input type="radio" name="jz-model" value={m.id} checked={form.model === m.id} onChange={() => set("model", m.id)} />
                      <span className="jz-model-name">{m.label}</span>
                      <span className="muted small">
                        {formatContext(m.context)} · {m.vision ? "images" : "no images"}
                        {m.available ? "" : " · not offered by Blablador right now"}
                      </span>
                      {form.model === m.id && <span className="jz-model-default">default</span>}
                    </label>
                  ))}
                </fieldset>
              )}
            </Card>

            <Card title="Indexing" subtitle="Zotero's own text extraction, embedded with Blablador">
              <div className="grid2 id-dir">
                {field("max_pages", "Skip PDFs longer than (pages)", {
                  inputMode: "numeric",
                  placeholder: "50",
                  describedBy: hint("max_pages"),
                })}
                <p className="hint" id={hint("max_pages")}>
                  0 = no limit. Skipped PDFs can still be indexed one by one with “Index anyway”.</p>
              </div>
            </Card>

            <Card
              title="Web search"
              subtitle="Tavily, for when your library has no answer"
              footer={
                <p className="hint" id={hint("tavily_api_key")}>
                  Used in Balanced answers when you turn on 🌐, and in Deep answers. Get a key at tavily.com.
                </p>
              }
            >
              {field("tavily_api_key", "Tavily API key", {
                type: "password",
                placeholder: settings?.tavily_key_set ? "saved — leave empty to keep" : "Not set (web search off)",
                optional: true,
                describedBy: hint("tavily_api_key"),
              })}
            </Card>
          </form>
        )}
      </div>

      <footer className="settings-foot">
        {saveError && (
          <span className="result bad" role="alert">
            {saveError}
          </span>
        )}
        {usable && (
          <span className={savedNotice && !saveError ? "result good" : "muted small"} role="status">
            {saveError ? "" : savedNotice ? "✓ Saved." : dirty ? "Unsaved changes." : ""}
          </span>
        )}
        <span className="spacer" />
        {usable && (
          <button type="submit" form="jz-settings-form" className="btn primary" disabled={busy}>
            {saving ? "Saving…" : "Save"}
          </button>
        )}
      </footer>
    </>
  );
}

// ---------------------------------------------------------------- pieces

interface FieldOpts {
  type?: "text" | "password";
  placeholder?: string;
  optional?: boolean;
  inputMode?: "numeric" | "text";
  /** The id of a hint about this field, read after its name. */
  describedBy?: string;
}

function Field({
  name,
  label,
  value,
  onChange,
  error,
  disabled,
  type = "text",
  placeholder,
  optional,
  inputMode,
  describedBy,
}: FieldOpts & {
  name: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className={`field${error ? " invalid" : ""}`}>
      <label className="field-label" htmlFor={id}>
        {label}
        {optional && <span className="optional"> · optional</span>}
      </label>
      <input
        id={id}
        name={name}
        type={type}
        value={value}
        placeholder={placeholder}
        inputMode={inputMode}
        autoComplete={type === "password" ? "new-password" : "off"}
        spellCheck={false}
        disabled={disabled}
        aria-invalid={error ? true : undefined}
        aria-describedby={[error ? errorId : null, describedBy].filter(Boolean).join(" ") || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
      {error && (
        <span className="field-error" id={errorId}>
          {error}
        </span>
      )}
    </div>
  );
}

function ResultLine({ result }: { result?: Result }) {
  if (!result || result.pending) return null;
  return (
    <span className={`result ${result.ok ? "good" : "bad"}`}>
      {result.ok ? "✓ " : ""}
      {result.message || (result.ok ? "OK" : "Failed")}
    </span>
  );
}

function Card({
  title,
  subtitle,
  children,
  result,
  onTest,
  busy = false,
  footer,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  result?: Result;
  onTest?: () => void;
  busy?: boolean;
  footer?: ReactNode;
}) {
  return (
    <section className="card">
      <div className="card-head">
        <h3>{title}</h3>
        {subtitle && <span className="muted small">{subtitle}</span>}
      </div>
      {children}
      {onTest && (
        <div className="card-test">
          <div className="card-actions">
            <button type="button" className="btn small" onClick={onTest} disabled={busy}>
              {result?.pending ? "Testing…" : "Test"}
            </button>
          </div>
          {/* Always present (empty until a result), so screen readers announce the result. */}
          <div className="card-results" role="status">
            {result && !result.pending ? <ResultLine result={result} /> : null}
          </div>
        </div>
      )}
      {footer}
    </section>
  );
}
