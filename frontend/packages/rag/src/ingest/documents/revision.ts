// juena-rag's document revision, as proposed in docs/execution-plan-documents/REVISIONS-AND-ARTIFACTS.md
// (src/juena_rag/ingest/documents/revision.py there, not built yet at the pinned commit):
//
//     content = sha256(document.md).hexdigest()
//     settings = json.dumps(chunking, sort_keys=True, separators=(",", ":"))
//     revision = sha256(f"{content}\x00{settings}".encode()).hexdigest()[:16]

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** A document's revision: the Markdown the agent reads, and how it was chunked. */
export function document_revision(markdown: Uint8Array, chunking: Record<string, unknown>): string {
  const content = bytesToHex(sha256(markdown));
  return bytesToHex(sha256(utf8ToBytes(`${content}\x00${pyJsonDumps(chunking)}`))).slice(0, 16);
}

/**
 * Python's json.dumps(value, sort_keys=True, separators=(",", ":")), with its default ensure_ascii,
 * for what chunker settings hold: strings, integers, booleans, None, lists and dicts. A float is
 * refused, because JavaScript cannot tell 1.0 from 1 and Python writes them differently.
 */
export function pyJsonDumps(value: unknown): string {
  if (value === null) return "null";
  if (value === true) return "true";
  if (value === false) return "false";
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) throw new TypeError(`only integers can be written as Python writes them, not ${value}`);
    return String(value);
  }
  if (typeof value === "string") {
    // ensure_ascii: everything outside space..~ as \uXXXX (lowercase, surrogate pairs for astral).
    return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  }
  if (Array.isArray(value)) return `[${value.map(pyJsonDumps).join(",")}]`;
  if (typeof value === "object") {
    // Python sorts str keys by code point.
    const keys = Object.keys(value).sort((a, b) => {
      const x = [...a].map((c) => c.codePointAt(0)!);
      const y = [...b].map((c) => c.codePointAt(0)!);
      for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
      return x.length - y.length;
    });
    return `{${keys.map((k) => `${pyJsonDumps(k)}:${pyJsonDumps((value as Record<string, unknown>)[k])}`).join(",")}}`;
  }
  throw new TypeError(`cannot write a ${typeof value} as JSON`);
}
