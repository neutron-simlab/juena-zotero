// Writes updates.json, the file Zotero reads (the manifest's update_url) to update an installed
// JüNA-Zotero. The release workflow runs it after the build:
//   node scripts/update-manifest.mjs <owner/repo> <out.json>
// It describes the version just built: where its .xpi will be on GitHub, and that file's hash.

import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const [repo, out] = process.argv.slice(2);
if (!repo || !out) throw new Error("usage: node scripts/update-manifest.mjs <owner/repo> <out.json>");

const manifest = JSON.parse(readFileSync(join(here, "build/addon/manifest.json"), "utf8"));
const { id, strict_min_version, strict_max_version } = manifest.applications.zotero;
const xpi = readFileSync(join(here, "build/juena-zotero.xpi"));

const updates = {
  addons: {
    [id]: {
      updates: [
        {
          version: manifest.version,
          update_link: `https://github.com/${repo}/releases/download/v${manifest.version}/juena-zotero.xpi`,
          update_hash: `sha256:${createHash("sha256").update(xpi).digest("hex")}`,
          applications: { zotero: { strict_min_version, strict_max_version } },
        },
      ],
    },
  },
};
writeFileSync(out, `${JSON.stringify(updates, null, 2)}\n`);
console.log(`Wrote ${out} for ${id} ${manifest.version}`);
