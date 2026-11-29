// juena-core's tool labels (server/streaming/tool_labels.py): the activity line the UI shows while a
// tool runs.

export type ToolLabel = (args: Record<string, unknown>) => string;

export const LABEL_CHARS = 70;
// Characters Markdown (and LaTeX) would read as formatting.
const MARKDOWN_CHARS = /([\\`*_{}[\]<>#|~$])/g;

const pyStr = (value: unknown) => (value === null || value === undefined ? "" : typeof value === "boolean" ? (value ? "True" : "False") : String(value));

/** `value` on one line, cut to `limit` characters. */
export function short(value: unknown, limit = LABEL_CHARS): string {
  const text = pyStr(value).split(/\s+/).filter(Boolean).join(" ");
  return [...text].length <= limit ? text : `${[...text].slice(0, limit).join("").trimEnd()}…`;
}

/** `value` as inline code, or "" when there is nothing to show. */
export function code(value: unknown): string {
  const text = short(value).replaceAll("`", "'");
  return text ? `\`${text}\`` : "";
}

/** `value` in quotation marks, escaped, or "" when there is nothing to show. */
export function quote(value: unknown): string {
  const text = short(value).replace(MARKDOWN_CHARS, "\\$1");
  return text ? `“${text}”` : "";
}

/** An action and its detail, leaving the detail out when it is empty. */
export const describe = (action: string, detail = "", sep = " ") => (detail ? `${action}${sep}${detail}` : action);

export const DEFAULT_TOOL_LABELS: Record<string, ToolLabel> = {
  ask_user: (args) => describe("Question for you", quote(args.question), ": "),
};

/** The activity-log line for one tool call; the application's labels win over core's. */
export function describeToolCall(name: string, args: unknown, labels: Record<string, ToolLabel> = {}): string {
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  const label = labels[name] ?? DEFAULT_TOOL_LABELS[name];
  if (label) return label(a);
  const first = Object.values(a).find((v) => (typeof v === "string" || typeof v === "number") && String(v).trim()) ?? "";
  const detail = short(first).replace(MARKDOWN_CHARS, "\\$1");
  return detail ? `${name}(${detail})` : name;
}
