// Where a host keeps the composer's choices (level, model, web): Zotero's prefs in the plugin,
// localStorage in the web app.

export interface PrefStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

/** localStorage under a prefix; silently does nothing where storage is unavailable. */
export function localPrefs(prefix = "jz-"): PrefStore {
  return {
    get(key) {
      try {
        return localStorage.getItem(prefix + key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        localStorage.setItem(prefix + key, value);
      } catch {
        // storage unavailable
      }
    },
  };
}

/** For tests and hosts without storage. */
export function memoryPrefs(initial: Record<string, string> = {}): PrefStore {
  const values = new Map(Object.entries(initial));
  return {
    get: (key) => values.get(key) ?? null,
    set: (key, value) => void values.set(key, value),
  };
}
