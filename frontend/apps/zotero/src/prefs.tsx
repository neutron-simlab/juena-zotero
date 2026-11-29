// Entry of content/prefs.js, the script of Zotero's Settings → JüNA pane. Zotero runs it in a
// sandbox of the Settings window before the pane's markup exists; the markup's load and unload
// handlers then call JuenaZoteroPrefs.mount/unmount on the window.

import { createRoot, type Root } from "react-dom/client";
import settingsCss from "@juena-zotero/settings/settings.css";
import panelCss from "./panel.css";
import { PrefsPane } from "./PrefsPane.tsx";

const STYLE_ID = "juena-zotero-prefs-style";
const HTML_NS = "http://www.w3.org/1999/xhtml";
const roots = new Map<Element, Root>();

function mount(container: Element): void {
  const doc = container.ownerDocument;
  if (!doc.getElementById(STYLE_ID)) {
    const style = doc.createElementNS(HTML_NS, "style");
    style.id = STYLE_ID;
    style.textContent = `${settingsCss}\n${panelCss}`;
    doc.documentElement.appendChild(style);
  }
  const target = container.querySelector(".jz-prefs-root") ?? container;
  if (roots.has(target)) return;
  const root = createRoot(target);
  roots.set(target, root);
  root.render(<PrefsPane />);
}

function unmount(container: Element): void {
  const target = container.querySelector(".jz-prefs-root") ?? container;
  roots.get(target)?.unmount();
  roots.delete(target);
}

// The pane's inline handlers run in the window's scope, not this sandbox's.
(window as unknown as { JuenaZoteroPrefs: unknown }).JuenaZoteroPrefs = { mount, unmount };
