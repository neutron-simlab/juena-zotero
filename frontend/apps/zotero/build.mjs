// Build the Zotero plugin: copy addon/ to build/addon, bundle src/ into content/panel.js (the chat),
// content/prefs.js (the settings pane) and content/engine.js (the engine), and zip the result into
// build/juena-zotero.xpi.
//
//   npm run build            (from frontend/apps/zotero, or `npm run build:zotero` in frontend/)
//   node build.mjs --dev     a development build: unminified, with the dev harness (dev/harness.js)
//                            and its secret in content/dev/; Zotero loads build/addon directly

import { build } from "esbuild";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const dev = process.argv.includes("--dev");
const outDir = join(here, "build");
const addonDir = join(outDir, "addon");
const xpi = join(outDir, "juena-zotero.xpi");

// Empty build/addon rather than deleting it: in a dev install Zotero points at this folder.
rmSync(xpi, { force: true });
if (existsSync(addonDir)) for (const entry of readdirSync(addonDir)) rmSync(join(addonDir, entry), { recursive: true, force: true });
cpSync(join(here, "addon"), addonDir, { recursive: true });

// The embedder's tokenizer (Qwen3-Embedding-8B at a pinned revision; see
// packages/engine/src/parsing/tokenizer.ts): from .cache/, else from the local Hugging Face cache,
// else downloaded once. Shipped as content/tokenizer/.
const TOKENIZER = { repo: "Qwen/Qwen3-Embedding-8B", revision: "1d8ad4ca9b3dd8059ad90a75d4983776a23d44af" };
// Its LICENSE (Apache-2.0) ships with it.
const TOKENIZER_FILES = ["tokenizer.json", "tokenizer_config.json", "LICENSE"];
async function ensureTokenizer() {
  const dir = join(here, ".cache", `${TOKENIZER.repo.replace("/", "--")}@${TOKENIZER.revision}`);
  mkdirSync(dir, { recursive: true });
  for (const file of TOKENIZER_FILES) {
    const target = join(dir, file);
    if (existsSync(target)) continue;
    const hfCache = join(homedir(), ".cache/huggingface/hub", `models--${TOKENIZER.repo.replace("/", "--")}`, "snapshots", TOKENIZER.revision, file);
    if (existsSync(hfCache)) {
      cpSync(realpathSync(hfCache), target);
      continue;
    }
    const url = `https://huggingface.co/${TOKENIZER.repo}/resolve/${TOKENIZER.revision}/${file}`;
    const response = await fetch(url);
    if (!response.ok) throw new Error(`could not download ${url}: HTTP ${response.status}`);
    writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  }
  mkdirSync(join(addonDir, "content/tokenizer"), { recursive: true });
  for (const file of TOKENIZER_FILES) cpSync(join(dir, file), join(addonDir, "content/tokenizer", file));
}
await ensureTokenizer();

// Dev builds carry the harness and a per-checkout secret (.dev-token, not in version control).
if (dev) {
  const tokenFile = join(here, ".dev-token");
  if (!existsSync(tokenFile)) writeFileSync(tokenFile, `${randomBytes(24).toString("hex")}\n`, { mode: 0o600 });
  mkdirSync(join(addonDir, "content/dev"), { recursive: true });
  cpSync(join(here, "dev/harness.js"), join(addonDir, "content/dev/harness.js"));
  cpSync(join(here, "dev/probe-window.xhtml"), join(addonDir, "content/dev/probe-window.xhtml"));
  cpSync(tokenFile, join(addonDir, "content/dev/token.txt"));
}

// The manifest's version follows package.json.
const { version } = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));
const manifestPath = join(addonDir, "manifest.json");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
manifest.version = version;
// Releases built by CI point Zotero at the updates.json published with each GitHub release.
if (process.env.JUENA_UPDATE_URL) manifest.applications.zotero.update_url = process.env.JUENA_UPDATE_URL;
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

// KaTeX (math in answers): its stylesheet as text, with the fonts shipped in the add-on and loaded
// from chrome://juena-zotero/content/katex/ (relative URLs would resolve against Zotero's windows).
const katexCssPath = createRequire(import.meta.url).resolve("katex/dist/katex.min.css");
const katexFonts = join(dirname(katexCssPath), "fonts");
mkdirSync(join(addonDir, "content/katex"), { recursive: true });
for (const font of readdirSync(katexFonts).filter((f) => f.endsWith(".woff2"))) {
  cpSync(join(katexFonts, font), join(addonDir, "content/katex", font));
}
const katexCss = readFileSync(katexCssPath, "utf8").replace(
  /src:url\(fonts\/([^)]+?)\.woff2\) format\("woff2"\)[^;}]*/g,
  'src:url(chrome://juena-zotero/content/katex/$1.woff2) format("woff2")',
);
const katexCssModule = {
  name: "katex-css",
  setup(b) {
    b.onResolve({ filter: /^katex-css$/ }, () => ({ path: "katex-css", namespace: "katex-css" }));
    b.onLoad({ filter: /.*/, namespace: "katex-css" }, () => ({ contents: katexCss, loader: "text" }));
  },
};

// The engine bundle runs LangChain inside Zotero: Node built-ins map to the stand-ins in
// packages/core/src/browser (real hashes, a synchronous AsyncLocalStorage, path helpers) or to an
// empty module for Node-only code paths, and `process` is a private stand-in (never Zotero's global).
const browserShims = join(here, "../../packages/core/src/browser");
const SHIMMED = { async_hooks: "async_hooks.ts", crypto: "crypto.ts", path: "path.ts", util: "util.ts" };
const NODE_ONLY = new Set([
  "fs", "fs/promises", "os", "child_process", "worker_threads", "zlib", "net", "tls", "http", "https",
  "process", "readline", "v8", "vm", "perf_hooks", "module", "assert",
]);
// (Bare "events", "buffer", "url" and "stream" are left to npm packages of those names, as in the
// Zotero test of the agent; only their node: forms map to the empty module.)
const nodeShims = {
  name: "node-shims",
  setup(b) {
    b.onResolve({ filter: /^(node:)?[a-z_]+(\/[a-z_]+)?$/ }, (args) => {
      const name = args.path.replace(/^node:/, "");
      if (SHIMMED[name]) return { path: join(browserShims, SHIMMED[name]) };
      if (args.path.startsWith("node:") || NODE_ONLY.has(name)) return { path: join(browserShims, "empty.ts") };
      return undefined;
    });
  },
};

const shared = {
  plugins: [katexCssModule],
  bundle: true,
  // Zotero 10 runs Firefox 140 ESR.
  target: "firefox140",
  jsx: "automatic",
  loader: { ".css": "text" },
  define: { "process.env.NODE_ENV": dev ? '"development"' : '"production"' },
  minify: !dev,
  legalComments: "eof",
  logLevel: "warning",
  // Which files went in: the third-party notices list the packages they come from (paths in the
  // metafile are relative to absWorkingDir).
  metafile: true,
  absWorkingDir: here,
};

const results = await Promise.all([
  // The chat UI: the item pane, the JüNA window, the item list column. One global, JuenaZoteroPanel,
  // in each window that loads it.
  build({
    ...shared,
    entryPoints: [join(here, "src/index.tsx")],
    outfile: join(addonDir, "content/panel.js"),
    format: "iife",
    globalName: "JuenaZoteroPanel",
  }),
  // The Settings → JüNA pane; it puts JuenaZoteroPrefs on the Settings window itself.
  build({
    ...shared,
    entryPoints: [join(here, "src/prefs.tsx")],
    outfile: join(addonDir, "content/prefs.js"),
    format: "iife",
  }),
  // The engine: loaded once per Zotero process into a hidden window by bootstrap.js.
  build({
    ...shared,
    plugins: [nodeShims],
    entryPoints: [join(here, "src/engine-entry.ts")],
    outfile: join(addonDir, "content/engine.js"),
    format: "iife",
    globalName: "JuenaEngineBundle",
    banner: { js: readFileSync(join(browserShims, "process.js"), "utf8") },
    define: {
      ...shared.define,
      process: "__juenaProcess",
      // Dev builds only: where the probes read the Blablador key (juena-zotero/.env, read by code,
      // never logged) and the local test data (juena-zotero/.data). Empty in a release build.
      __JUENA_DEV_ENV_FILE__: JSON.stringify(dev ? join(here, "../../../.env") : ""),
      __JUENA_DEV_DATA_DIR__: JSON.stringify(dev ? join(here, "../../../.data") : ""),
    },
  }),
  // The chunk worker: the engine starts it while indexing (a ChromeWorker, no DOM).
  build({
    ...shared,
    plugins: [nodeShims],
    entryPoints: [join(here, "src/chunk-worker-entry.ts")],
    outfile: join(addonDir, "content/chunk-worker.js"),
    format: "iife",
    banner: { js: readFileSync(join(browserShims, "process.js"), "utf8") },
    define: { ...shared.define, process: "__juenaProcess" },
  }),
]);

// The licences: JüNA-Zotero's own (MIT), and the notices of everything it ships from others (MIT,
// ISC, Apache-2.0 and BSD all ask for their notice to travel with the code).
cpSync(join(here, "../../../LICENSE"), join(addonDir, "LICENSE"));
writeFileSync(join(addonDir, "THIRD_PARTY_NOTICES.txt"), thirdPartyNotices(results.map((r) => r.metafile)));

/** Every npm package esbuild bundled (from its metafiles), and the tokenizer, each with its licence. */
function thirdPartyNotices(metafiles) {
  const dirs = new Set();
  for (const meta of metafiles) {
    for (const input of Object.keys(meta.inputs)) {
      // The last node_modules/<package> or node_modules/@scope/<package> in the path.
      const m = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//);
      if (m) dirs.add(resolve(here, m[1]));
    }
  }
  const licenceFile = (dir) => {
    const file = readdirSync(dir).find((f) => /^(licen[sc]e|copying)(\.|$)/i.test(f));
    return file ? readFileSync(join(dir, file), "utf8").trim() : null;
  };
  const parts = new Map();
  for (const dir of dirs) {
    if (!existsSync(join(dir, "package.json"))) {
      // A copy another package vendored into its own dist (…/.pnpm/<name>@<version>/node_modules/<name>),
      // without package.json or licence file. Its notice comes from a regular copy nearby, if any.
      const v = dir.match(/\.pnpm\/[^/]+@([^/@]+)\/node_modules\/((?:@[^/]+\/)?[^/]+)$/);
      let owner = dirname(dir);
      while (!existsSync(join(owner, "package.json"))) owner = dirname(owner);
      const ownerName = JSON.parse(readFileSync(join(owner, "package.json"), "utf8")).name;
      const [version, name] = v ? [v[1], v[2]] : ["", dir.split("/").pop()];
      let text = null;
      for (let d = owner; !text && d !== dirname(d); d = dirname(d)) {
        const copy = join(d, "node_modules", name);
        if (existsSync(join(copy, "package.json"))) text = licenceFile(copy);
      }
      const key = `${name} ${version}`.trim();
      if (!parts.has(key)) {
        parts.set(
          key,
          `${key} (vendored inside ${ownerName})\nhttps://www.npmjs.com/package/${name}\n\n` +
            (text ?? `(${ownerName} ships this copy without its licence file; see the package page above.)`),
        );
      }
      continue;
    }
    const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
    const key = `${pkg.name} ${pkg.version}`;
    if (parts.has(key)) continue;
    const url = typeof pkg.repository === "string" ? pkg.repository : (pkg.repository?.url ?? pkg.homepage ?? "");
    const text = licenceFile(dir) ?? `(The package has no licence file; its package.json says ${pkg.license}.)`;
    parts.set(key, `${key} (${pkg.license ?? "see below"})${url ? `\n${url}` : ""}\n\n${text}`);
  }
  const tokenizer = readFileSync(join(addonDir, "content/tokenizer/LICENSE"), "utf8").trim();
  parts.set(
    "~tokenizer",
    `Qwen3-Embedding-8B tokenizer, revision ${TOKENIZER.revision} (Apache-2.0)\nhttps://huggingface.co/${TOKENIZER.repo}\nShipped as content/tokenizer/.\n\n${tokenizer}`,
  );
  const rule = "=".repeat(80);
  const sorted = [...parts.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, text]) => text);
  return `JüNA-Zotero includes the following software by others. Each keeps its own licence, given below.\n\n${rule}\n${sorted.join(`\n\n${rule}\n`)}\n`;
}

// A release build must not ship the dev harness or its secret.
if (!dev && existsSync(join(addonDir, "content/dev"))) {
  throw new Error("content/dev/ is in a release build; it belongs to `node build.mjs --dev` only");
}

execFileSync("zip", ["-qr", xpi, "."], { cwd: addonDir });
console.log(`Built ${xpi}${dev ? " (dev build: Zotero loads build/addon directly)" : ""}`);
