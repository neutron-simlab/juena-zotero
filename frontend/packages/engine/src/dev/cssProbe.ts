// Dev builds only: how Zotero lays out the first shown element matching `sel` in its main window
// and in the JüNA window: its box, the computed styles that size it, where its text sits inside
// it, and the style rules that apply. Read-only, apart from the optional clicks below.
//   sel=<selector>         what to measure (default: the quick-action chips)
//   open=library|paper     open the JüNA window on that tab first, and close it after
//   click=<selector>       click this in the main window first (e.g. a mode switch)
//   after=<selector>       click this in the main window when done (to switch back)
//   iconcheck=1            draw content/icons/icon.svg in a light and a dark context and report the
//                          disc's colour in each (does the single icon follow the theme?)
//   errors=1               also list Zotero's recent errors (with match=<text>: count those with it)
//   sels=<a>|<b>|…         also a one-line summary per selector and window (the Settings window too)
//   prefs=1                open Settings → JüNA first, and close it after
//   swap=1                 replace the main window's panel bundle with this build's and draw the
//                          library item pane's JüNA section with it (what a reload does once
//                          Zotero runs the current bootstrap.js; dev reloads keep the old one)

import type { Probe } from "./probes.ts";

const PROPS = [
  "display", "box-sizing", "height", "min-height", "max-height", "padding-top", "padding-bottom",
  "border-top-width", "border-bottom-width", "margin-top", "margin-bottom", "line-height", "font-size",
  "font-family", "vertical-align", "align-items", "appearance", "background-image", "list-style-image",
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The document's style rules (in @media and @layer too) that match `el` and size it, with their sheets. */
function matchingRules(doc: Document, el: Element): { sheet: string; selector: string; text: string }[] {
  const found: { sheet: string; selector: string; text: string }[] = [];
  const walk = (rules: CSSRuleList, sheet: string) => {
    for (const rule of Array.from(rules)) {
      const style = rule as CSSStyleRule;
      if (style.selectorText) {
        let hit = false;
        try {
          hit = el.matches(style.selectorText);
        } catch {
          hit = false;
        }
        if (hit && /height|padding|margin|line-height|appearance|font|display/.test(style.style.cssText)) {
          found.push({ sheet, selector: style.selectorText, text: style.style.cssText });
        }
      } else if ((rule as CSSGroupingRule).cssRules) {
        walk((rule as CSSGroupingRule).cssRules, sheet);
      }
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    try {
      walk(sheet.cssRules, String(sheet.href ?? "inline").split("/").slice(-2).join("/"));
    } catch {
      // A sheet that cannot be read.
    }
  }
  return found;
}

export const css: Probe = async (env, params) => {
  const Services = (globalThis as any).Services;
  const sel = params.sel ?? ".jz-actions button";
  const main = env.Zotero.getMainWindow();
  const out: Record<string, unknown> = { sel };

  let opened: any = null;
  if (params.open && !Services.wm.getMostRecentWindow("juena:chat")) {
    main.openDialog("chrome://juena-zotero/content/chat.xhtml", "juena-chat", "chrome,resizable,centerscreen,dialog=no", { tab: params.open });
    for (let i = 0; i < 100 && !(opened = Services.wm.getMostRecentWindow("juena:chat")); i++) await sleep(50);
    for (let i = 0; i < 100 && !opened?.document.querySelector(sel); i++) await sleep(50);
  }
  let prefsOpened: any = null;
  if (params.prefs && !Services.wm.getMostRecentWindow("zotero:pref")) {
    env.Zotero.Utilities.Internal.openPreferences("juena-zotero-prefs");
    for (let i = 0; i < 100 && !(prefsOpened = Services.wm.getMostRecentWindow("zotero:pref")); i++) await sleep(50);
    for (let i = 0; i < 200 && !prefsOpened?.document.querySelector("#jz-settings-form"); i++) await sleep(50);
  }
  if (params.swap) {
    const J = env.Zotero.JuenaZotero;
    const old = main.JuenaZoteroPanel;
    main.JuenaZoteroPanel = undefined;
    old?.destroy();
    // (A swap right after another finds no old copy to destroy; loading again is harmless.)
    Services.scriptloader.loadSubScriptWithOptions(J.rootURI + "content/panel.js", { target: main, ignoreCache: true });
    main.JuenaZoteroPanel.init({ paneID: J.paneID });
    const item = main.ZoteroPane?.getSelectedItems?.()[0] ?? null;
    // The library's item pane only; a reader tab's side pane (#zotero-context-pane) is left alone.
    // Every JüNA section, each as Zotero draws it: the library's item pane with the selected item, a
    // reader tab's side pane with that tab's paper.
    const mounts = Array.from(main.document.querySelectorAll(".jz-mount")) as HTMLElement[];
    const swap: string[] = [];
    for (const mount of mounts) {
      try {
        const tabId = (mount.closest("item-details") as HTMLElement | null)?.dataset.tabId;
        const reader = mount.closest("#zotero-context-pane") && tabId ? env.Zotero.Reader.getByTabID(tabId) : null;
        const attachment = reader ? env.Zotero.Items.get(reader.itemID) : null;
        if (reader) main.JuenaZoteroPanel.render(mount, { item: attachment?.parentItem ?? attachment, tabType: "reader" });
        else main.JuenaZoteroPanel.render(mount, { item, tabType: "library" });
      } catch (e: any) {
        swap.push(`render failed: ${e?.stack || e}`);
      }
    }
    for (let i = 0; i < 60 && !main.document.querySelector(".jz-panel"); i++) await sleep(50);
    await sleep(500);
    swap.push(...mounts.map((m) => `mount: connected ${m.isConnected}, children ${m.childElementCount}, html ${m.innerHTML.slice(0, 120)}`));
    swap.push(`panel bundle: ${typeof main.JuenaZoteroPanel?.render}, item ${item?.id ?? "none"}`);
    out.swap = swap;
  }
  if (params.click) {
    (main.document.querySelector(params.click) as HTMLElement | null)?.click();
    for (let i = 0; i < 40 && !main.document.querySelector(sel); i++) await sleep(50);
  }


  // `mark=1` tags the main window's panel bundle, so a later run shows whether a reload replaced it.
  if (main.JuenaZoteroPanel && params.mark) main.JuenaZoteroPanel.__probeMark = new Date().toISOString();
  out.panelMark = main.JuenaZoteroPanel ? (main.JuenaZoteroPanel.__probeMark ?? "unmarked (a new copy)") : "no panel";
  const windows: [string, any][] = [["main", main], ["juena", Services.wm.getMostRecentWindow("juena:chat")]];
  for (const [name, win] of windows) {
    const all: HTMLElement[] = win ? Array.from(win.document.querySelectorAll(sel)) : [];
    // The first one on screen (hidden tabs and collapsed panes have no box).
    const el = all.find((e) => e.getClientRects().length > 0) ?? all[0] ?? null;
    if (!el) {
      out[name] = "none";
      continue;
    }
    const style = win.getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const range = win.document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const top = box.top + parseFloat(style.borderTopWidth);
    const bottom = box.bottom - parseFloat(style.borderBottomWidth);
    out[name] = {
      content: (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 160),
      count: all.length,
      shown: all.filter((e) => e.getClientRects().length > 0).length,
      box: { top: +box.top.toFixed(2), height: box.height, width: box.width, lines: el.getClientRects().length },
      text: { height: text.height, gapAbove: +(text.top - top).toFixed(2), gapBelow: +(bottom - text.bottom).toFixed(2) },
      styles: Object.fromEntries(PROPS.map((p) => [p, style.getPropertyValue(p)])),
      rules: matchingRules(win.document, el),
    };
  }

  if (params.sels) {
    // Per selector and window: how many, the first shown one's height, and where its text sits.
    const summary: Record<string, Record<string, string>> = {};
    const all: [string, any][] = [...windows, ["prefs", Services.wm.getMostRecentWindow("zotero:pref")]];
    for (const s of params.sels.split("|")) {
      summary[s] = {};
      for (const [name, win] of all) {
        const found: HTMLElement[] = win ? Array.from(win.document.querySelectorAll(s)) : [];
        const el = found.find((e) => e.getClientRects().length > 0);
        if (!el) continue;
        const style = win.getComputedStyle(el);
        const box = el.getBoundingClientRect();
        const range = win.document.createRange();
        range.selectNodeContents(el);
        const text = range.getBoundingClientRect();
        const above = text.top - box.top - parseFloat(style.borderTopWidth);
        const below = box.bottom - parseFloat(style.borderBottomWidth) - text.bottom;
        // Text selection: `user-select: auto` takes its value from the parent (Zotero's windows set
        // `none` on their root), so name the nearest ancestor that sets one.
        let setter: Element | null = el;
        while (setter && win.getComputedStyle(setter).userSelect === "auto") setter = setter.parentElement;
        const setBy = setter ? `${win.getComputedStyle(setter).userSelect} from ${setter.localName}${setter.id ? `#${setter.id}` : ""}${setter.classList.length ? `.${[...setter.classList].join(".")}` : ""}` : "auto everywhere";
        let select = `select ${style.userSelect} (${setBy})`;
        // drag=1: what a real mouse drag across the element's first line of text selects (the
        // element is scrolled into view for it, and its scroller put back after).
        if (params.drag) {
          // The first of these on screen: scrolled into view, its first line's middle is inside it.
          let target: HTMLElement | null = null;
          let line: DOMRect | null = null;
          let scroller: HTMLElement | null = null;
          let before = 0;
          for (const candidate of found) {
            if (!candidate.checkVisibility()) continue;
            scroller = candidate.closest(".thread") as HTMLElement | null;
            before = scroller?.scrollTop ?? 0;
            candidate.scrollIntoView({ block: "center" });
            await sleep(100);
            const r = win.document.createRange();
            r.selectNodeContents(candidate);
            const first = r.getClientRects()[0];
            const hit = first && win.document.elementFromPoint(first.left + first.width / 2, first.top + first.height / 2);
            if (first && hit && candidate.contains(hit)) {
              target = candidate;
              line = first;
              break;
            }
            if (scroller) scroller.scrollTop = before;
          }
          select += target ? ` · drag over #${found.indexOf(target) + 1}` : " · none under the mouse";
          if (line) {
            const y = line.top + line.height / 2;
            const utils = win.windowUtils;
            utils.sendMouseEvent("mousedown", line.left + 1, y, 0, 1, 0);
            for (let x = line.left + 10; x < line.right - 1; x += 20) utils.sendMouseEvent("mousemove", x, y, 0, 1, 0);
            utils.sendMouseEvent("mousemove", line.right - 1, y, 0, 1, 0);
            utils.sendMouseEvent("mouseup", line.right - 1, y, 0, 1, 0);
            const dragged = win.getSelection().toString();
            win.getSelection().removeAllRanges();
            select += `, drag selects ${JSON.stringify(dragged.slice(0, 40))} (${dragged.length} chars)`;
          }
          if (scroller) scroller.scrollTop = before;
        }
        summary[s][name] = `h ${box.height.toFixed(1)} · max ${style.maxHeight} · margin ${style.margin} · text ${above.toFixed(1)}/${below.toFixed(1)} · ${found.length}× · ${select}`;
      }
    }
    out.summary = summary;
  }
  if (params.iconcheck) {
    const doc = main.document;
    const sample = async (scheme: string) => {
      const img = doc.createElementNS("http://www.w3.org/1999/xhtml", "img") as HTMLImageElement;
      img.style.cssText = `position:fixed;left:-200px;top:0;width:100px;height:100px;color-scheme:${scheme}`;
      doc.documentElement.append(img);
      img.src = "chrome://juena-zotero/content/icons/icon.svg";
      await img.decode();
      const canvas = doc.createElementNS("http://www.w3.org/1999/xhtml", "canvas") as HTMLCanvasElement;
      canvas.width = canvas.height = 100;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(img, 0, 0, 100, 100);
      const [r, g, b] = ctx.getImageData(10, 50, 1, 1).data; // inside the disc, left of the artwork
      img.remove();
      return "#" + [r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("");
    };
    out.iconDisc = { light: await sample("light"), dark: await sample("dark"), zoteroDark: main.matchMedia("(prefers-color-scheme: dark)").matches };
  }
  opened?.close();
  prefsOpened?.close();
  if (params.after) (main.document.querySelector(params.after) as HTMLElement | null)?.click();
  if (params.errors) {
    const errors: string[] = (env.Zotero.getErrors?.(true) ?? []).map(String);
    out.errors = errors.filter((e) => !/Content-Security-Policy/.test(e)).slice(-12).map((e) => e.slice(0, 700));
    // `match=<text>`: how many of all logged errors contain it.
    if (params.match) out.errorCount = errors.filter((e) => e.includes(params.match)).length;
    // Where the recent script errors came from (file:line), from the console service.
    const Ci = (globalThis as any).Components.interfaces;
    out.errorSources = (Services.console.getMessageArray() ?? [])
      .filter((m: any) => m instanceof Ci.nsIScriptError && !/Content-Security-Policy/.test(m.errorMessage))
      .slice(-10)
      .map((m: any) => `${m.errorMessage.slice(0, 120)} @ ${String(m.sourceName).split("/").slice(-2).join("/")}:${m.lineNumber}`);
  }
  return out;
};
