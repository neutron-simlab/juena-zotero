/* JüNA dev harness: routes on Zotero's local server (127.0.0.1:23119) for driving the engine
 * from a terminal while developing. Copied into the add-on only by `node build.mjs --dev`; a
 * release build refuses to finish if content/dev/ is present.
 *
 * Every request must carry the build's secret in `X-Juena-Dev` and no `Origin` header (Zotero
 * itself also turns away requests from browsers). Routes:
 *   GET /juena-dev/ping                 plugin version, engine up or not, its start time or error
 *   GET /juena-dev/reload               reloads the add-on from its folder (after a rebuild)
 *   GET /juena-dev/probe?name=…&…       starts a Phase 0 probe in the engine
 *   GET /juena-dev/status               the probe's log and results
 */

/* global Zotero, ChromeUtils, Services */

var JuenaDevHarness = (() => {
  let token = null;
  const paths = [];

  const json = (status, body) => [status, "application/json", JSON.stringify(body)];

  function refuse(request) {
    const headers = request.headers || {};
    if (headers.origin) return json(403, { error: "requests from web pages are not accepted" });
    if (!token || headers["x-juena-dev"] !== token) return json(403, { error: "missing or wrong X-Juena-Dev" });
    return null;
  }

  function route(path, handler) {
    function Endpoint() {}
    Endpoint.prototype = {
      supportedMethods: ["GET"],
      // One parameter: Zotero's server awaits the returned value only for one-argument init().
      init: async function (request) {
        const refused = refuse(request);
        if (refused) return refused;
        try {
          return json(200, await handler(request.searchParams));
        } catch (e) {
          return json(500, { error: String((e && e.stack) || e) });
        }
      },
    };
    Zotero.Server.Endpoints[path] = Endpoint;
    paths.push(path);
  }

  async function engineOf(J) {
    if (J.engine) return J.engine;
    if (J.enginePromise) await J.enginePromise;
    if (!J.engine) throw new Error(`engine not running: ${J.engineError || "unknown reason"}`);
    return J.engine;
  }

  return {
    async start(J) {
      token = String(await Zotero.File.getContentsFromURLAsync(J.rootURI + "content/dev/token.txt")).trim();
      route("/juena-dev/ping", async () => ({
        version: J.version,
        engine: Boolean(J.engine),
        engineVersion: J.engine ? J.engine.version : null,
        startedAt: J.engine ? J.engine.startedAt : null,
        error: J.engineError || null,
        phase: J.enginePhase,
      }));
      route("/juena-dev/reload", async () => {
        const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
        // Answer first: reloading shuts this harness down.
        Zotero.Promise.delay(200).then(async () => {
          try {
            // Gecko keeps serving cached copies of bootstrap.js, this harness and chrome:// files
            // across a reload unless its caches are flushed.
            Services.obs.notifyObservers(null, "startupcache-invalidate");
            Services.obs.notifyObservers(null, "chrome-flush-caches");
            const addon = await AddonManager.getAddonByID(J.id);
            await addon.reload();
          } catch (e) {
            Zotero.logError(e);
          }
        });
        return { reloading: true };
      });
      route("/juena-dev/probe", async (query) => {
        const params = Object.fromEntries(query.entries());
        return (await engineOf(J)).probe(params.name, params);
      });
      route("/juena-dev/status", async () => JSON.parse(JSON.stringify((await engineOf(J)).probeStatus())));
    },
    stop() {
      for (const path of paths) delete Zotero.Server.Endpoints[path];
      paths.length = 0;
      token = null;
    },
  };
})();
