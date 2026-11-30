import { createContext } from "react";
import type { Passage } from "@juena-zotero/client";
import type { Citation } from "./transcript.ts";

/**
 * How rendered links and answer actions behave. Without handlers, links are ordinary links that
 * open in a new tab (the web app); the Zotero plugin handles every click itself so nothing
 * navigates its window.
 */
export interface LinkHandlers {
  onCite?: (citation: Citation) => void;
  onExternalLink?: (href: string) => void;
  /** Load a cited passage, for the sources listed under an answer. */
  loadPassage?: (attachmentKey: string, chunk: number, revision?: string | null) => Promise<Passage>;
  /** Save one answer as a Zotero note (the plugin only). */
  saveNote?: (question: string, answer: string, meta?: string) => Promise<void>;
  /** Add the cited passages to their PDFs as highlights (the plugin only). */
  highlight?: (citations: Citation[]) => Promise<HighlightResult>;
}

export interface HighlightResult {
  created: number;
  /** Already highlighted the same way, so not added twice. */
  existing: number;
  /** No PDF in this library, or no position known for the passage. */
  missing: number;
  /** The paper was re-indexed after the answer: the passage may have changed, so it is left alone. */
  changed: number;
}

export const LinkContext = createContext<LinkHandlers>({});
