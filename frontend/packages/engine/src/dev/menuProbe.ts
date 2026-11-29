// Dev builds only: whether Zotero's MenuManager accepts the collection menu's shape (bootstrap.js
// registers the real one at startup, which a dev reload does not re-run). Registers the shape under
// a probe id, without and with a top-level separator, and removes each again at once.

import type { Probe } from "./probes.ts";

export const menus: Probe = async (env) => {
  const Z = env.Zotero;
  const item = (l10nID: string) => ({ menuType: "menuitem", l10nID, onShowing: () => {}, onCommand: () => {} });
  const items = [item("juena-zotero-menu-chat-collection"), item("juena-zotero-menu-index-collection")];
  const attempt = (menus: unknown[]) => {
    const id = Z.MenuManager.registerMenu({ menuID: "juena-zotero-probe-collection", pluginID: Z.JuenaZotero.id, target: "main/library/collection", menus });
    if (id) Z.MenuManager.unregisterMenu(id);
    return id ? "accepted" : "refused";
  };
  return {
    // What startup registered: a menu id each for Tools → JüNA and the collection menu (false if refused).
    registered: Z.JuenaZotero.menuIDs,
    withoutSeparator: attempt(items),
    withSeparator: attempt([{ menuType: "separator" }, ...items]),
  };
};
