// Stand-in for node:crypto in Zotero: real hashes (from @noble/hashes), never an approximation.
// Anything else a bundled library asks of node:crypto throws, so nothing silently computes a wrong
// value. (juena-rag's chunk ids do not come through here: the rag package hashes with
// @noble/hashes directly.)
import { md5, sha1 } from "@noble/hashes/legacy.js";
import { sha256, sha512 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

const ALGORITHMS: Record<string, (data: Uint8Array) => Uint8Array> = { sha256, sha512, sha1, md5 };

export function createHash(algorithm: string) {
  const hash = ALGORITHMS[algorithm.toLowerCase()];
  if (!hash) throw new Error(`createHash("${algorithm}") is not available in Zotero`);
  const parts: Uint8Array[] = [];
  const api = {
    update(data: string | Uint8Array) {
      parts.push(typeof data === "string" ? utf8ToBytes(data) : data);
      return api;
    },
    digest(encoding?: string) {
      const all = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let offset = 0;
      for (const p of parts) {
        all.set(p, offset);
        offset += p.length;
      }
      const out = hash(all);
      if (encoding === undefined) return out;
      if (encoding === "hex") return bytesToHex(out);
      throw new Error(`digest("${encoding}") is not available in Zotero`);
    },
  };
  return api;
}

export function randomUUID(): string {
  return globalThis.crypto.randomUUID();
}

export default { createHash, randomUUID };
