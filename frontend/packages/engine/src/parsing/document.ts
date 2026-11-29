// document.md: the text of one indexed revision, the file juena-rag's documented route for documents
// names as the source's artifact (artifact_format "markdown"; juena-rag's
// docs/execution-plan-documents/REVISIONS-AND-ARTIFACTS.md). paper_read reads it, chunks point into it
// with start_line/end_line, and its hash, with the chunker's settings, is the revision.
//
// Written from the same blocks and the same text the chunker uses, in reading order: headings as
// "# " lines, every other kept block as it is, a blank line between blocks, and "<!-- page N -->"
// before the first block of each page (N counts from 1, as chunk pages do). Running headers and
// footers and the text inside figures are left out, as in the chunks. Sections the chunker skips
// (references, acknowledgments) stay in, so the agent can still read them.

import { bodyText, headingText, kept } from "./chunker.ts";
import { type SdtNode, pagesOf } from "./sdt.ts";

export interface DocumentMarkdown {
  markdown: string;
  /**
   * Per block index, the block's first and last line in `markdown`, counting from 1 (as juena-rag's
   * line_of: a line ends at "\n"); null for a block that is not in it.
   */
  lines: ([number, number] | null)[];
}

export function documentMarkdown(blocks: SdtNode[]): DocumentMarkdown {
  const out: string[] = [];
  const lines: ([number, number] | null)[] = blocks.map(() => null);
  const paragraph = (text: string): [number, number] => {
    if (out.length) out.push("");
    const first = out.length + 1;
    out.push(...text.split("\n"));
    return [first, out.length];
  };
  let page = 0;
  blocks.forEach((block, index) => {
    if (!kept(block)) return;
    const heading = block.type === "heading";
    const text = heading ? headingText(block) : bodyText(block);
    if (!text) return;
    const first = pagesOf(block)[0];
    if (first !== undefined && first > page) {
      page = first;
      paragraph(`<!-- page ${page} -->`);
    }
    lines[index] = paragraph(heading ? `# ${text}` : text);
  });
  return { markdown: out.length ? `${out.join("\n")}\n` : "", lines };
}
