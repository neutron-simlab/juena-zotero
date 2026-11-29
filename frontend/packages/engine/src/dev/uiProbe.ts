// Dev builds only: checks the UI's keyboard and screen-reader wiring in the real JüNA window and
// Settings → JüNA. It presses keys and reads attributes; it never sends, saves, copies or deletes.
// It opens the windows it needs and closes the ones it opened.

import type { Probe } from "./probes.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function until<T>(get: () => T | null | undefined | false, ms = 5000): Promise<T | null> {
  for (let t = 0; t < ms; t += 50) {
    const value = get();
    if (value) return value;
    await sleep(50);
  }
  return null;
}

/** A keydown as the user's key would send it (built in the element's own window). */
function key(el: Element, name: string, init: Record<string, unknown> = {}): void {
  const win = el.ownerDocument!.defaultView as any;
  el.dispatchEvent(new win.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true, ...init }));
}

/** Media rules Firefox parsed in a document's style sheets, by condition. */
function mediaRules(doc: Document, condition: string): number {
  let n = 0;
  for (const sheet of Array.from(doc.styleSheets)) {
    let rules: CSSRuleList;
    try {
      rules = sheet.cssRules;
    } catch {
      continue;
    }
    for (const rule of Array.from(rules)) {
      if ((rule as CSSMediaRule).conditionText?.includes(condition)) n++;
    }
  }
  return n;
}

export const ui: Probe = async (env, params, log) => {
  // `tab=paper` checks the Paper chat (the paper selected in Zotero) instead of the Library chat.
  const tab = params.tab === "paper" ? "paper" : "library";
  const Services = (globalThis as any).Services;
  const Zotero = env.Zotero;
  const checks: Record<string, string> = {};
  const check = (name: string, ok: boolean, detail = "") => {
    checks[name] = ok ? "ok" : `FAIL ${detail}`.trim();
    log(`${name}: ${checks[name]}`);
  };
  const skip = (name: string, why: string) => {
    checks[name] = `skipped: ${why}`;
    log(`${name}: ${checks[name]}`);
  };

  // ------------------------------------------------------------ the JüNA window
  let win = Services.wm.getMostRecentWindow("juena:chat");
  const openedWindow = !win;
  if (!win) {
    Zotero.getMainWindow().openDialog(
      "chrome://juena-zotero/content/chat.xhtml",
      "juena-chat",
      "chrome,resizable,centerscreen,dialog=no",
      { tab },
    );
    win = await until(() => Services.wm.getMostRecentWindow("juena:chat"));
  } else {
    win.JuenaZoteroPanel?.navigateWindow?.({ tab });
  }
  const doc: Document = win.document;
  const tablist = await until(() => doc.querySelector('.jz-window-tablist[role="tablist"]'));
  if (!tablist) throw new Error("the JüNA window did not render its tabs");
  await sleep(300);

  try {
    // Tabs: one Tab stop, arrows select and focus, each panel named by its tab.
    const tabs = Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]'));
    const selected = () => tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
    const panelOf = (tab: HTMLElement) => doc.querySelector<HTMLElement>(`[role="tabpanel"][aria-labelledby="${tab.id}"]`);
    check("tabs: the tablist holds only tabs", Array.from(tablist.children).every((c) => c.getAttribute("role") === "tab"));
    const start = selected();
    check("tabs: one Tab stop, the selected tab", tabs.filter((t) => t.tabIndex === 0).length === 1 && tabs[start]?.tabIndex === 0);
    check("tabs: every tab has its panel", tabs.every((t) => panelOf(t)));
    tabs[start].focus();
    key(tabs[start], "ArrowRight");
    await sleep(150);
    const next = selected();
    check(
      "tabs: → selects and focuses the next tab, and shows its panel",
      next === (start + 1) % tabs.length && doc.activeElement === tabs[next] && panelOf(tabs[next])?.hidden === false,
      `selected ${next}`,
    );
    key(tabs[next], "Home");
    await sleep(150);
    check("tabs: Home goes to the first tab", selected() === 0 && doc.activeElement === tabs[0]);
    tabs[start].click();
    await sleep(300);

    const pane = panelOf(tabs[start])!;

    // Thinking level: radio buttons, one Tab stop, arrows check and focus.
    const group = pane.querySelector('[role="radiogroup"][aria-label="Thinking level"]');
    if (group) {
      const radios = Array.from(group.querySelectorAll<HTMLElement>('[role="radio"]'));
      const checkedAt = () => radios.findIndex((r) => r.getAttribute("aria-checked") === "true");
      const r0 = checkedAt();
      check("levels: one Tab stop, the checked level", radios.filter((r) => r.tabIndex === 0).length === 1 && radios[r0]?.tabIndex === 0);
      radios[r0].focus();
      key(radios[r0], "ArrowRight");
      await sleep(150);
      const r1 = checkedAt();
      check("levels: → checks and focuses the next level", r1 === (r0 + 1) % radios.length && doc.activeElement === radios[r1], `checked ${r1}`);
      key(radios[r1], "ArrowLeft");
      await sleep(150);
      check("levels: ← goes back (the level is as before)", checkedAt() === r0 && doc.activeElement === radios[r0]);
    } else {
      skip("levels", `no level picker in the ${tab} pane`);
    }

    // Icon-only buttons are named. Zotero's item pane keeps what it drew before a dev reload until
    // it draws the section again, so its buttons count only once it shows this build's markup.
    const unnamedIn = (d: Document) => Array.from(d.querySelectorAll<HTMLElement>(".jz-icon-btn")).filter((b) => !b.getAttribute("aria-label"));
    const unnamed = unnamedIn(doc);
    check("icon buttons: all have a name (JüNA window)", unnamed.length === 0, unnamed.map((b) => b.title).join(" | "));
    const mainDoc: Document = Zotero.getMainWindow().document;
    const mainButtons = mainDoc.querySelectorAll(".jz-icon-btn").length;
    if (!mainButtons) skip("icon buttons (item pane)", "the JüNA section is not showing");
    else if (!mainDoc.querySelector('.jz-icon-btn[aria-haspopup="menu"]')) skip("icon buttons (item pane)", "still drawn by the build before the reload");
    else {
      const unnamedMain = unnamedIn(mainDoc);
      check("icon buttons: all have a name (item pane)", unnamedMain.length === 0, unnamedMain.map((b) => b.title).join(" | "));
    }

    // History menu: keyboard open enters it, arrows move, Escape returns, focus leaving closes it.
    const textarea = pane.querySelector<HTMLTextAreaElement>("textarea");
    const history = pane.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"][aria-label^="Earlier"]');
    const openMenu = () => pane.querySelector<HTMLElement>('[role="menu"]');
    if (history && !history.disabled && textarea) {
      history.focus();
      history.click(); // detail 0, as from Enter or Space
      const menu = await until(openMenu);
      check("menu: named by its button, button says expanded", menu?.getAttribute("aria-labelledby") === history.id && history.getAttribute("aria-expanded") === "true");
      const items = await until(() => {
        const found = Array.from(openMenu()?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
        return found.length ? found : null;
      }, 4000);
      if (items) {
        await sleep(100);
        check("menu: a keyboard open focuses the first item", doc.activeElement === items[0]);
        check("menu: items are not Tab stops", items.every((i) => i.tabIndex === -1));
        if (items.length > 1) {
          key(items[0], "ArrowDown");
          await sleep(50);
          check("menu: ↓ moves to the next item", doc.activeElement === items[1]);
          key(items[1], "End");
          await sleep(50);
          check("menu: End goes to the last item", doc.activeElement === items[items.length - 1]);
        }
      } else {
        skip("menu: items", `no earlier ${tab} chats`);
      }
      const describe = (el: Element | null) => (el ? `${el.nodeName.toLowerCase()}${el.id ? "#" + el.id : ""}${el.className ? "." + String(el.className).split(" ")[0] : ""}` : "none");
      const before = describe(doc.activeElement);
      key(doc.activeElement ?? history, "Escape");
      await sleep(150);
      check(
        "menu: Escape closes it and returns focus to the button",
        !openMenu() && doc.activeElement === history,
        `focus before ${before}, after ${describe(doc.activeElement)}, menu ${openMenu() ? "open" : "closed"}`,
      );

      history.dispatchEvent(new win.MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
      await sleep(200);
      check("menu: a pointer open keeps focus on the button", !!openMenu() && doc.activeElement === history);
      textarea.focus();
      // Gecko sends no focus events to a window in the background; send the one Tab would.
      if (!doc.hasFocus()) textarea.dispatchEvent(new win.FocusEvent("focusin", { bubbles: true }));
      await sleep(150);
      check("menu: focus moving away closes it", !openMenu());
      checks["info: the JüNA window had focus"] = String(doc.hasFocus());
    } else {
      skip("menu", "History is off or JüNA is not ready");
    }

    // @ list: the message box points at the list and its highlighted option; an input method's
    // Enter is left alone.
    if (textarea && !textarea.disabled) {
      const setValue = (value: string) => {
        Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, value);
        textarea.setSelectionRange(value.length, value.length);
        textarea.dispatchEvent(new win.Event("input", { bubbles: true }));
      };
      textarea.focus();
      setValue("@a");
      const list = await until(() => pane.querySelector<HTMLElement>('[role="listbox"]'));
      check("@ list: the message box controls the list", !!list && textarea.getAttribute("aria-controls") === list.id);
      const options = await until(() => {
        const found = Array.from(pane.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]'));
        return found.length ? found : null;
      }, 6000);
      if (list && options) {
        const highlighted = options.find((o) => o.getAttribute("aria-selected") === "true");
        check("@ list: points at the highlighted option", !!highlighted && textarea.getAttribute("aria-activedescendant") === highlighted.id);
        check("@ list: options are not Tab stops", options.every((o) => o.tabIndex === -1));
        if (options.length > 1) {
          key(textarea, "ArrowDown");
          await sleep(150);
          check("@ list: ↓ moves what it points at", textarea.getAttribute("aria-activedescendant") === `${list.id}-1`);
        }
        key(textarea, "Enter", { isComposing: true });
        await sleep(200);
        check(
          "@ list: Enter while an input method composes picks nothing",
          !!pane.querySelector('[role="listbox"]') && textarea.value === "@a",
          `value "${textarea.value}"`,
        );
      } else {
        skip("@ list: options", "the library search found nothing for “a”");
      }
      key(textarea, "Escape");
      await sleep(150);
      check("@ list: Escape closes it and the pointers go", !pane.querySelector('[role="listbox"]') && !textarea.hasAttribute("aria-controls"));
      setValue("");
    } else {
      skip("@ list", "JüNA is not ready");
    }

    // Delete bar: only Cancel is ever pressed.
    const trash = pane.querySelector<HTMLButtonElement>('button[aria-label="Delete this chat"]');
    if (trash && !trash.disabled) {
      trash.focus();
      trash.click();
      const bar = await until(() => pane.querySelector<HTMLElement>('[role="alertdialog"]'), 2000);
      const cancel = Array.from(bar?.querySelectorAll<HTMLButtonElement>("button") ?? []).find((b) => b.textContent?.trim() === "Cancel");
      await sleep(100);
      check("delete bar: named by its question", !!bar && !!doc.getElementById(bar.getAttribute("aria-labelledby") ?? "")?.textContent?.includes("Delete this chat"));
      check("delete bar: focus starts on Cancel", !!cancel && doc.activeElement === cancel);
      if (cancel) {
        cancel.click();
        await sleep(150);
        check("delete bar: Cancel returns focus to the trash button", !pane.querySelector('[role="alertdialog"]') && doc.activeElement === trash);
      }
    } else {
      skip("delete bar", `no chat open in the ${tab} pane`);
    }

    // Status regions that exist before they have anything to say.
    const reporting = Array.from(pane.querySelectorAll('.msg-copy[title="Copy answer"], .msg-copy[title$="as a Zotero note"]'));
    if (reporting.length) {
      check(
        "copy, save as note: each has a status line beside it",
        reporting.every((c) => c.nextElementSibling?.matches('.jz-sr[role="status"]')),
        `${reporting.length} buttons`,
      );
    } else {
      skip("copy, save as note", "no answers in the open chat");
    }
    check("notices: the chat's notice area is a status region", !!pane.querySelector('.jz-view > [role="status"]'));

    // CSS: Firefox parsed the motion and high-contrast rules.
    const motion = mediaRules(doc, "prefers-reduced-motion");
    const contrast = mediaRules(doc, "forced-colors");
    check("css: reduced-motion rules parsed", motion >= 3, `${motion}`);
    check("css: high-contrast rules parsed", contrast >= 3, `${contrast}`);
    checks["info: reduced motion is on here"] = String(win.matchMedia("(prefers-reduced-motion: reduce)").matches);
  } finally {
    if (openedWindow) win.close();
  }

  // ------------------------------------------------------------ Settings → JüNA
  const prefsWasOpen = !!Services.wm.getMostRecentWindow("zotero:pref");
  Zotero.Utilities.Internal.openPreferences("juena-zotero-prefs");
  const prefs = await until(() => Services.wm.getMostRecentWindow("zotero:pref"));
  try {
    const sdoc: Document | undefined = prefs?.document;
    const form = sdoc && (await until(() => sdoc.querySelector<HTMLFormElement>("#jz-settings-form"), 10000));
    if (sdoc && form) {
      const inputs = Array.from(form.querySelectorAll<HTMLInputElement>(".field input"));
      const labels = Array.from(sdoc.querySelectorAll<HTMLLabelElement>("label[for]"));
      check("settings: every field has its own label", inputs.length > 0 && inputs.every((i) => i.id && labels.some((l) => l.htmlFor === i.id)), `${inputs.length} fields`);
      check("settings: no label wraps a field", !form.querySelector("label.field"));
      // The Models list comes from Blablador a moment after the form; its hint is one of the four.
      const models = await until(() => form.querySelector(".jz-models"), 5000);
      const described = Array.from(form.querySelectorAll<HTMLElement>("[aria-describedby]"));
      check(
        "settings: hints are linked and exist",
        described.length >= (models ? 4 : 3) && described.every((el) => el.getAttribute("aria-describedby")!.split(" ").every((id) => sdoc.getElementById(id))),
        `${described.length} linked`,
      );
      check("settings: the Test result line is a status region", !!form.querySelector('.card-results[role="status"]'));
      check("settings: the footer has a status region", !!sdoc.querySelector('.settings-foot [role="status"]'));
      const levels = sdoc.querySelector('.jz-levels-pref[role="radiogroup"]');
      check("settings: the level group is named", !!sdoc.getElementById(levels?.getAttribute("aria-labelledby") ?? "")?.textContent?.includes("Thinking level"));
    } else {
      skip("settings", "the JüNA settings form did not show (engine not running?)");
    }
  } finally {
    if (!prefsWasOpen) prefs?.close();
  }

  const failed = Object.entries(checks).filter(([, v]) => v.startsWith("FAIL")).map(([k]) => k);
  return { failed, checks };
};
