// Quick actions: the chips of an empty chat and the "/" menu. Pure data.

export interface QuickAction {
  id: string;
  label: string;
  prompt: string;
  /** Only offered when an image is attached. */
  needsImage?: boolean;
  /** Only offered with several papers (papers added with @, or a library chat). */
  needsPapers?: boolean;
}

const COMPARE_TABLE: QuickAction = {
  id: "table",
  label: "Compare in a table",
  prompt:
    "Compare the papers in scope in a Markdown table with one row per paper and columns for the question, " +
    "method, data, main result and limitations. Cite the passage behind each cell.",
  needsPapers: true,
};

export const PAPER_ACTIONS: QuickAction[] = [
  {
    id: "summarize",
    label: "Summarize",
    prompt: "Summarize this paper: the question it asks, what it did, and what it found. Cite the pages.",
  },
  {
    id: "findings",
    label: "Key findings",
    prompt: "List the key findings of this paper, each with the passage that supports it.",
  },
  {
    id: "methods",
    label: "Methods",
    prompt: "Explain the methods of this paper: data, setup, and how the results were obtained.",
  },
  {
    id: "limitations",
    label: "Limitations",
    prompt: "What are the limitations of this paper, both those the authors state and any others you see?",
  },
  {
    id: "figure",
    label: "Explain this figure",
    prompt: "Explain the attached figure: what it shows, how to read it, and what it means for the paper's claims.",
    needsImage: true,
  },
  COMPARE_TABLE,
];

export const LIBRARY_ACTIONS: QuickAction[] = [
  {
    id: "compare",
    label: "Compare these papers",
    prompt: "Compare the papers in scope: their questions, methods and findings, and where they agree or disagree.",
  },
  {
    id: "says",
    label: "What does my library say about…",
    prompt: "What does my library say about ",
  },
  {
    id: "find",
    label: "Find papers on…",
    prompt: "Which papers in my library discuss ",
  },
  {
    id: "open",
    label: "Open questions",
    prompt: "What open questions and gaps do the papers in scope point out? Cite where each is raised.",
  },
  COMPARE_TABLE,
];

/** What the reader's selection buttons ask about the quoted text. */
export function selectionPrompt(action: "explain" | "define" | "translate", language = "English"): string {
  if (action === "explain") return "Explain this passage in plain words, in the context of the paper.";
  if (action === "define") return "Define the key terms in this passage as this paper uses them.";
  return `Translate this passage into ${language}. Keep technical terms accurate.`;
}

/** A prompt ending in a space or an ellipsis is a sentence to finish, not a question to send. */
export const isTemplate = (action: QuickAction) => /[\s…]$/.test(action.prompt);
