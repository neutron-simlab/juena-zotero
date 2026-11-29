/* JüNA-Zotero: bootstrap for Zotero 7–10.
 *
 * Registers:
 * - the JüNA section of the item pane (in the library and beside the PDF in reader tabs);
 * - Ask JüNA / Explain / Define / Translate in the reader's text-selection popup;
 * - a JüNA pane in Zotero's Settings;
 * - Tools → JüNA → Paper Chat / Library Chat / Indexing…, and a collection's
 *   "Chat with this collection" / "Index with JüNA";
 * - a "JüNA" column for the item list (● indexed, ○ not yet, ⏭ too long);
 * - chrome://juena-zotero/content/, for the JüNA window.
 *
 * The UI is a React bundle (content/panel.js) loaded into each main window and into the JüNA
 * window; this file only wires Zotero's hooks to it.
 *
 * The engine (content/engine.js: indexing, search, the agent, the database) runs once per Zotero
 * process, in a hidden chrome window, and is reached as Zotero.JuenaZotero.engine. A shutdown
 * blocker closes it before Zotero's profile goes away.
 */

/* global Zotero, Services, Components, ChromeUtils, PathUtils, APP_SHUTDOWN */

var JuenaZotero = {
  id: null,
  version: null,
  rootURI: null,
  paneID: null,
  prefPaneID: "juena-zotero-prefs",
  chromeHandle: null,
  menuIDs: [],
  columnKey: null,
  onSelectionPopup: null,
  // The engine: its hidden window, the running instance, and its start-up promise or error.
  hiddenFrame: null,
  engine: null,
  enginePromise: null,
  engineError: null,
  // Where starting the engine has got to (for the dev harness's ping when it does not come up).
  enginePhase: "not started",
  shutdownBlocker: null,
};

function log(message) {
  Zotero.debug(`JüNA-Zotero: ${message}`);
}

/** Start the engine in a hidden chrome window: one per Zotero process, whatever windows are open. */
async function startEngine() {
  const { HiddenFrame } = ChromeUtils.importESModule("resource://gre/modules/HiddenFrame.sys.mjs");
  JuenaZotero.enginePhase = "creating the hidden window";
  JuenaZotero.hiddenFrame = new HiddenFrame();
  const win = await JuenaZotero.hiddenFrame.get();
  JuenaZotero.enginePhase = "loading engine.js";
  Services.scriptloader.loadSubScriptWithOptions(JuenaZotero.rootURI + "content/engine.js", {
    target: win,
    ignoreCache: true,
  });
  JuenaZotero.enginePhase = "starting the engine";
  JuenaZotero.engine = await win.JuenaEngineBundle.start({
    Zotero,
    dataDir: PathUtils.join(Zotero.DataDirectory.dir, "juena"),
    version: JuenaZotero.version,
    log,
    dev: Boolean(globalThis.JuenaDevHarness),
  });
  // Close the database and stop jobs before the profile goes away, also when Zotero quits.
  const { AsyncShutdown } = ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs");
  JuenaZotero.shutdownBlocker = () => closeEngine();
  AsyncShutdown.profileBeforeChange.addBlocker("JüNA-Zotero: close the engine", JuenaZotero.shutdownBlocker);
  JuenaZotero.enginePhase = "running";
}

async function waitForPreviousEngine() {
  const previous = Zotero.JuenaZoteroClosing;
  if (!previous) return;
  JuenaZotero.enginePhase = "waiting for the previous engine to close";
  await Promise.race([previous.catch(() => undefined), Zotero.Promise.delay(20_000)]);
  if (Zotero.JuenaZoteroClosing === previous) delete Zotero.JuenaZoteroClosing;
}

async function closeEngine() {
  const engine = JuenaZotero.engine;
  JuenaZotero.engine = null;
  try {
    await engine?.close();
  } catch (e) {
    Zotero.logError(e);
  }
  JuenaZotero.hiddenFrame?.destroy();
  JuenaZotero.hiddenFrame = null;
}

/** The panel bundle in this window, loaded on first use. */
function panelFor(win) {
  if (!win.JuenaZoteroPanel) {
    Services.scriptloader.loadSubScriptWithOptions(JuenaZotero.rootURI + "content/panel.js", {
      target: win,
      ignoreCache: true,
    });
    win.JuenaZoteroPanel.init({ paneID: JuenaZotero.paneID });
  }
  return win.JuenaZoteroPanel;
}

function mainPanel() {
  let win = Zotero.getMainWindow();
  return win ? panelFor(win) : null;
}

function registerMenus(id) {
  let open = (args) => mainPanel()?.openWindow(args);
  JuenaZotero.menuIDs.push(
    Zotero.MenuManager.registerMenu({
      menuID: "juena-zotero-tools",
      pluginID: id,
      target: "main/menubar/tools",
      menus: [
        {
          menuType: "submenu",
          l10nID: "juena-zotero-menu-tools",
          menus: [
            { menuType: "menuitem", l10nID: "juena-zotero-menu-paper", onCommand: () => open({ tab: "paper" }) },
            { menuType: "menuitem", l10nID: "juena-zotero-menu-library", onCommand: () => open({ tab: "library" }) },
            { menuType: "menuitem", l10nID: "juena-zotero-menu-indexing", onCommand: () => open({ tab: "indexing" }) },
          ],
        },
      ],
    }),
  );

  // The collection a collection menu is about: one selected collection, else null (several rows,
  // My Library, saved searches, …).
  let collectionOf = (context) => {
    try {
      let rows = context.collectionTreeRows;
      let row = rows?.length === 1 ? rows[0] : null;
      return row && row.isCollection() ? row.ref : null;
    } catch {
      return null;
    }
  };
  let onlyForCollections = (event, context) => context.setVisible(!!collectionOf(context));
  JuenaZotero.menuIDs.push(
    Zotero.MenuManager.registerMenu({
      menuID: "juena-zotero-collection",
      pluginID: id,
      target: "main/library/collection",
      // No separator of our own: Zotero groups plugins' items in this menu under its own, and refuses
      // the whole menu if it has a top-level separator.
      menus: [
        {
          menuType: "menuitem",
          l10nID: "juena-zotero-menu-chat-collection",
          onShowing: onlyForCollections,
          onCommand: (event, context) => {
            let collection = collectionOf(context);
            if (collection) open({ tab: "library", collectionKey: collection.key });
          },
        },
        {
          menuType: "menuitem",
          l10nID: "juena-zotero-menu-index-collection",
          onShowing: onlyForCollections,
          onCommand: (event, context) => {
            let collection = collectionOf(context);
            if (collection) mainPanel()?.indexCollection(collection.key);
          },
        },
      ],
    }),
  );
}

function install() {}

async function startup({ id, version, rootURI }) {
  JuenaZotero.id = id;
  JuenaZotero.version = version;
  JuenaZotero.rootURI = rootURI;

  // An engine left by an earlier instance of the add-on (reloaded without a clean shutdown) still
  // holds the database: close it before starting ours.
  if (Zotero.JuenaZotero && Zotero.JuenaZotero !== JuenaZotero) {
    try {
      await Zotero.JuenaZotero.engine?.close();
      Zotero.JuenaZotero.hiddenFrame?.destroy();
    } catch (e) {
      Zotero.logError(e);
    }
  }
  Zotero.JuenaZotero = JuenaZotero;

  // chrome://juena-zotero/content/ for the JüNA window (a chrome document gets Zotero's globals).
  let aomStartup = Components.classes["@mozilla.org/addons/addon-manager-startup;1"].getService(
    Components.interfaces.amIAddonManagerStartup,
  );
  JuenaZotero.chromeHandle = aomStartup.registerChrome(Services.io.newURI(rootURI + "manifest.json"), [
    ["content", "juena-zotero", rootURI + "content/"],
  ]);

  // Dev builds only: routes for driving the engine from a terminal (see dev/harness.js).
  try {
    Services.scriptloader.loadSubScriptWithOptions(rootURI + "content/dev/harness.js", { target: globalThis, ignoreCache: true });
  } catch {
    // Not a dev build.
  }
  if (globalThis.JuenaDevHarness) {
    try {
      await globalThis.JuenaDevHarness.start(JuenaZotero);
      log("dev harness on");
    } catch (e) {
      Zotero.logError(e);
    }
  }

  // Zotero starts a reloaded or updated add-on before the previous instance has finished closing.
  // That instance leaves its closing on the Zotero object; our engine opens the database only after it.
  JuenaZotero.enginePromise = waitForPreviousEngine().then(startEngine).catch((e) => {
    JuenaZotero.engineError = String(e?.stack || e);
    Zotero.logError(e);
  });

  JuenaZotero.paneID = Zotero.ItemPaneManager.registerSection({
    paneID: "juena-chat",
    pluginID: id,
    // The logo, with a lighter disc in dark mode (Zotero picks the file by the theme).
    header: {
      l10nID: "juena-zotero-pane-header",
      icon: rootURI + "content/icons/icon16-light.svg",
      darkIcon: rootURI + "content/icons/icon16-dark.svg",
    },
    sidenav: {
      l10nID: "juena-zotero-pane-sidenav",
      icon: rootURI + "content/icons/icon20-light.svg",
      darkIcon: rootURI + "content/icons/icon20-dark.svg",
    },
    bodyXHTML: '<html:div class="jz-mount"></html:div>',
    onItemChange: ({ setEnabled }) => setEnabled(true),
    onRender: ({ doc, body, item, tabType }) => {
      try {
        panelFor(doc.defaultView).render(body, { item: item || null, tabType });
      } catch (e) {
        Zotero.logError(e);
      }
    },
    onDestroy: ({ doc, body }) => {
      doc.defaultView?.JuenaZoteroPanel?.unmount(body);
    },
  });
  if (!JuenaZotero.paneID) log("could not register the item pane section");

  // Ask JüNA quotes the selection; Explain, Define and Translate also send it.
  const SELECTION_ACTIONS = [
    { action: "ask", label: "Ask JüNA", title: "Quote the selection in the JüNA chat" },
    { action: "explain", label: "Explain", title: "Explain the selection in plain words" },
    { action: "define", label: "Define", title: "Define the terms in the selection" },
    { action: "translate", label: "Translate", title: "Translate the selection (language in Settings → JüNA)" },
  ];
  JuenaZotero.onSelectionPopup = ({ reader, doc, params, append }) => {
    let text = params?.annotation?.text;
    if (!text) return;
    let row = doc.createElement("div");
    row.style.cssText = "display: flex; flex-wrap: wrap; gap: 4px; margin: 4px 6px;";
    for (let { action, label, title } of SELECTION_ACTIONS) {
      let button = doc.createElement("button");
      button.textContent = label;
      button.title = title;
      button.style.cssText = "padding: 2px 8px; cursor: pointer;" + (action === "ask" ? " font-weight: 600;" : "");
      button.addEventListener("click", () => mainPanel()?.ask({ tabID: reader.tabID, text, action }));
      row.append(button);
    }
    append(row);
  };
  Zotero.Reader.registerEventListener("renderTextSelectionPopup", JuenaZotero.onSelectionPopup, id);

  try {
    await Zotero.PreferencePanes.register({
      pluginID: id,
      id: JuenaZotero.prefPaneID,
      src: rootURI + "content/preferences.xhtml",
      scripts: [rootURI + "content/prefs.js"],
      label: "JüNA",
      image: rootURI + "content/icons/icon.svg",
    });
  } catch (e) {
    Zotero.logError(e);
  }

  try {
    registerMenus(id);
  } catch (e) {
    Zotero.logError(e);
  }

  try {
    JuenaZotero.columnKey = Zotero.ItemTreeManager.registerColumn({
      dataKey: "juenaIndex",
      label: "JüNA",
      pluginID: id,
      width: "44",
      fixedWidth: true,
      dataProvider: (item) => Zotero.getMainWindow()?.JuenaZoteroPanel?.indexMark(item) ?? "",
    });
  } catch (e) {
    Zotero.logError(e);
  }

  // Installed or enabled while Zotero runs: windows are already open.
  for (let win of Zotero.getMainWindows()) onMainWindowLoad({ window: win });
  log("started");
}

function onMainWindowLoad({ window }) {
  window.MozXULElement.insertFTLIfNeeded("juena-zotero.ftl");
  // Load the bundle now, so the item list's JüNA column has its marks.
  try {
    panelFor(window);
  } catch (e) {
    Zotero.logError(e);
  }
}

function onMainWindowUnload({ window }) {
  // The bundle's top-level `var` cannot be deleted from the window (`delete` quietly fails), so a
  // reload or an update would keep using this copy; clearing it, before anything can throw, makes
  // panelFor load the new one.
  const panel = window.JuenaZoteroPanel;
  window.JuenaZoteroPanel = undefined;
  window.document.querySelector('link[href="juena-zotero.ftl"]')?.remove();
  panel?.destroy();
}


function shutdown(data, reason) {
  // Quitting Zotero: the shutdown blocker closes the engine.
  if (reason === APP_SHUTDOWN) return;
  globalThis.JuenaDevHarness?.stop();
  if (JuenaZotero.shutdownBlocker) {
    const { AsyncShutdown } = ChromeUtils.importESModule("resource://gre/modules/AsyncShutdown.sys.mjs");
    AsyncShutdown.profileBeforeChange.removeBlocker(JuenaZotero.shutdownBlocker);
    JuenaZotero.shutdownBlocker = null;
  }
  const engineClosed = closeEngine();
  // For the next instance of the add-on (a reload or an update starts before this one is done).
  Zotero.JuenaZoteroClosing = engineClosed;
  if (Zotero.JuenaZotero === JuenaZotero) delete Zotero.JuenaZotero;
  // Close the JüNA window before its chrome:// URL goes away.
  let windows = Services.wm.getEnumerator("juena:chat");
  while (windows.hasMoreElements()) windows.getNext().close();
  if (JuenaZotero.onSelectionPopup) {
    Zotero.Reader.unregisterEventListener("renderTextSelectionPopup", JuenaZotero.onSelectionPopup);
  }
  for (let menuID of JuenaZotero.menuIDs) if (menuID) Zotero.MenuManager.unregisterMenu(menuID);
  JuenaZotero.menuIDs = [];
  if (JuenaZotero.columnKey) Zotero.ItemTreeManager.unregisterColumn(JuenaZotero.columnKey);
  if (JuenaZotero.paneID) Zotero.ItemPaneManager.unregisterSection(JuenaZotero.paneID);
  for (let win of Zotero.getMainWindows()) onMainWindowUnload({ window: win });
  JuenaZotero.chromeHandle?.destruct();
  JuenaZotero.chromeHandle = null;
  JuenaZotero.paneID = null;
  JuenaZotero.columnKey = null;
  // Disabling, updating or reloading the add-on waits for the engine to close its database.
  return engineClosed;
}

function uninstall() {}
