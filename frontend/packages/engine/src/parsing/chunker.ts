// Chunks from Zotero's structured document text, by the rules of juena-for-zotero's Docling chunker
// (src/juena_for_zotero/indexing/chunks.py): at most 512 tokens of the embedding model, the heading in
// front of each chunk, references and acknowledgments left out. Headers and footers ("excluded") and
// the text inside figures ("image") are dropped; captions, tables and equations stay, in reading order.
//
// This is a line-for-line port of the reference chunker the blind comparison used
// (.data/parity/sdt/sdt_chunks.py, which scored as well as Docling), and must give identical chunks:
// Python's regular expressions and str.strip() are reproduced exactly (Unicode-aware \s, \W, \d, \b).

import { pyIsBlank } from "@juena-zotero/rag";
import { type SdtNode, pagesOf, textOf } from "./sdt.ts";
import type { TokenCounter } from "./tokenizer.ts";

export const MAX_TOKENS = 512;
/** Recorded in each revision, so changing a rule changes the revision. */
export const CHUNKER_ID = "zotero-sdt-chunker/1";

// Python's whitespace (str.isspace, and re's \s on str): JavaScript's \s differs.
const WS = "\\t\\n\\x0b\\x0c\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WS_RUNS = new RegExp(`[${WS}]+`, "gu");
const SENTENCE_ENDS = new RegExp(`(?<=[.!?])[${WS}]+`, "u");
const STRIP = new RegExp(`^[${WS}]+|[${WS}]+$`, "gu");
// Python: re.compile(r"^\W*(\d+\W*)?(references|bibliography|acknowledge?ments?)\b", re.IGNORECASE)
const SKIPPED = /^[^\p{L}\p{N}_]*(\p{Nd}+[^\p{L}\p{N}_]*)?(references|bibliography|acknowledge?ments?)(?![\p{L}\p{N}_])/iu;

const pyStrip = (s: string) => s.replace(STRIP, "");
/**
 * A string built by appending, with its token count kept as it grows, so the chunker does not
 * re-count a whole growing buffer at every step (the reference does: quadratic on long tables).
 *
 * Qwen3's tokenizer (NFC, then a split regex, then byte-level BPE per piece) splits the same way at
 * a "cut": a point after an ASCII letter or digit and before a space, newline or one of .,;:) .
 * No piece of the regex runs across it, nothing composes across it under NFC, and no added token
 * contains it. So for the last cut inside `text`, ntok(text + more) = ntok(text[:cut]) +
 * ntok(text[cut:] + more), exactly, and only the short tail is counted again. Checked by the
 * 223-paper parity test.
 */
class Tally {
  text = "";
  private cut = 0;
  /** ntok(text[:cut]) */
  private head = 0;
  private readonly ntok: (s: string) => number;
  constructor(ntok: (s: string) => number) {
    this.ntok = ntok;
  }
  /** ntok(text + more) */
  countWith(more: string): number {
    return this.head + this.ntok(this.text.slice(this.cut) + more);
  }
  /** text += more */
  add(more: string): void {
    const from = this.text.length;
    this.text += more;
    for (let i = this.text.length - 1; i >= Math.max(from, 1); i--) {
      if (CUT_AT.has(this.text[i]!) && ASCII_ALNUM.test(this.text[i - 1]!)) {
        this.head += this.ntok(this.text.slice(this.cut, i));
        this.cut = i;
        break;
      }
    }
  }
  reset(text: string): void {
    this.text = "";
    this.cut = 0;
    this.head = 0;
    this.add(text);
  }
}
const CUT_AT = new Set([" ", "\n", ".", ",", ";", ":", ")"]);
const ASCII_ALNUM = /^[A-Za-z0-9]$/;

/** The reference's `part = (part + " " + word).strip()`. */
function appendStripped(part: Tally, word: string): void {
  const next = pyStrip(`${part.text} ${word}`);
  if (next.startsWith(part.text)) part.add(next.slice(part.text.length));
  else part.reset(next);
}

/** Whether a block is part of the text: running headers and footers and figures are not. */
export const kept = (block: SdtNode) => block.flowClass !== "excluded" && block.type !== "image";
/** A heading block's text, on one line. */
export const headingText = (block: SdtNode) => pyStrip(textOf(block).replace(WS_RUNS, " "));
/** Any other block's text: runs of spaces and tabs made one space, line breaks kept. */
export const bodyText = (block: SdtNode) => pyStrip(textOf(block).replace(/[ \t]+/g, " "));

export interface SdtChunk {
  /** The heading put in front (null before the first heading). */
  heading: string | null;
  /** 1-based pages of the blocks the chunk came from, ascending. */
  pages: number[];
  text: string;
  /** Indexes (into the block list) of the blocks the chunk came from, in order. */
  blocks: number[];
}

/** The chunks of one paper. `counter` must be the embedding model's tokenizer. */
export function chunkBlocks(blocks: SdtNode[], counter: TokenCounter): SdtChunk[] {
  const cache = new Map<string, number>();
  const ntok = (s: string) => {
    let n = cache.get(s);
    if (n === undefined) {
      n = counter.count(s);
      cache.set(s, n);
    }
    return n;
  };
  const chunks: SdtChunk[] = [];
  let heading: string | null = null;
  let skipping = false;
  let buf: string[] = [];
  let pages = new Set<number>();
  let from: number[] = [];
  /** "\n".join(buf) */
  const joined = new Tally(ntok);

  const emit = () => {
    const body = buf.filter((t) => !pyIsBlank(t)).join("\n");
    if (!pyIsBlank(body)) {
      chunks.push({ heading, pages: [...pages].sort((a, b) => a - b), text: heading ? `${heading}\n${body}` : body, blocks: [...new Set(from)] });
    }
    buf = [];
    pages = new Set();
    from = [];
    joined.reset("");
  };

  blocks.forEach((block, index) => {
    if (!kept(block)) return;
    if (block.type === "heading") {
      emit();
      heading = headingText(block);
      skipping = SKIPPED.test(heading);
      return;
    }
    if (skipping) return;
    const text = bodyText(block);
    if (!text) return;
    const budget = MAX_TOKENS - (heading ? ntok(`${heading}\n`) : 0);
    // A block that alone is too long is split at sentence ends.
    let pieces = [text];
    if (ntok(text) > budget) {
      pieces = [];
      const units: string[] = [];
      for (const sentence of text.split(SENTENCE_ENDS)) {
        if (ntok(sentence) <= budget) {
          units.push(sentence);
          continue;
        }
        // No sentence ends (a flattened table): fall back to words.
        const part = new Tally(ntok);
        for (const word of sentence.split(" ")) {
          if (part.text && part.countWith(` ${word}`) > budget) {
            units.push(part.text);
            part.reset(word);
          } else appendStripped(part, word);
        }
        if (part.text) units.push(part.text);
      }
      const current = new Tally(ntok);
      for (const sentence of units) {
        if (current.text && current.countWith(` ${sentence}`) > budget) {
          pieces.push(current.text);
          current.reset(sentence);
        } else appendStripped(current, sentence);
      }
      if (current.text) pieces.push(current.text);
    }
    const blockPages = pagesOf(block);
    for (const piece of pieces) {
      // ntok("\n".join(buf + [piece])) > budget
      if (buf.length && joined.countWith(`\n${piece}`) > budget) emit();
      joined.add(buf.length ? `\n${piece}` : piece);
      buf.push(piece);
      for (const p of blockPages) pages.add(p);
      from.push(index);
    }
  });
  emit();
  return chunks;
}
