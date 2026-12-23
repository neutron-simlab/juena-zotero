import { Fragment, memo, useContext, useEffect, useMemo, useRef, useState, type ComponentProps, type MouseEvent } from "react";
import type { Passage } from "@juena-zotero/client";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { LinkContext, type HighlightResult } from "./links.ts";
import { Pressable } from "./Pressable.tsx";
import {
  citationsIn,
  messageText,
  openQuestion,
  parseCitation,
  type AskedQuestion,
  type CitedSource,
  type Step,
  type UiMessage,
} from "./transcript.ts";

/** Citation links from the agent point at the backend, which redirects to zotero://. */
function resolveHref(href: string | undefined): string | undefined {
  if (!href) return href;
  if (href.startsWith("/zotero/")) return `/api${href}`; // tolerate links written without the proxy prefix
  return href;
}

function urlTransform(url: string): string {
  return url.startsWith("zotero://") ? url : defaultUrlTransform(url);
}

function MarkdownLink({ href, children, node: _node, ...rest }: ComponentProps<"a"> & { node?: unknown }) {
  const { onCite, onExternalLink } = useContext(LinkContext);
  const target = resolveHref(href);
  const citation = parseCitation(target);
  const isCitation = citation !== null || !!target?.startsWith("zotero://");

  const onClick = (e: MouseEvent<HTMLAnchorElement>) => {
    if (citation && onCite) {
      e.preventDefault();
      onCite(citation);
    } else if (onExternalLink) {
      e.preventDefault();
      if (target) onExternalLink(target);
    }
  };
  // With handlers set, no click (middle or modified ones too) may follow the link.
  const intercept = !!(onCite || onExternalLink);

  return (
    <a
      {...rest}
      href={target}
      target="_blank"
      rel="noopener noreferrer"
      className={isCitation ? "citation" : undefined}
      title={isCitation ? "Open in Zotero" : target}
      onClick={intercept ? onClick : undefined}
      onAuxClick={intercept ? (e) => e.preventDefault() : undefined}
    >
      {children}
    </a>
  );
}

/**
 * An image in an answer loads only when the user asks: fetching a remote image would tell its host
 * that this computer is reading the answer.
 */
function MarkdownImage({ src, alt }: ComponentProps<"img"> & { node?: unknown }) {
  const [shown, setShown] = useState(false);
  const url = typeof src === "string" ? src : "";
  if (!url) return null;
  if (shown) return <img className="md-image" src={url} alt={alt ?? ""} />;
  let host = url;
  try {
    host = new URL(url).host || url;
  } catch {
    // Not a full address: show it as it is.
  }
  return (
    <button type="button" className="md-image-load" title={url} onClick={() => setShown(true)}>
      Show image{alt ? ` “${alt}”` : ""} from {host}
    </button>
  );
}

const markdownComponents = { a: MarkdownLink, img: MarkdownImage };
const remarkPlugins = [remarkGfm, remarkMath];
// A formula KaTeX cannot read is shown as its source, never as an error.
const rehypePlugins: NonNullable<ComponentProps<typeof ReactMarkdown>["rehypePlugins"]> = [
  [rehypeKatex, { throwOnError: false, strict: "ignore" }],
];

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={remarkPlugins}
        rehypePlugins={rehypePlugins}
        components={markdownComponents}
        urlTransform={urlTransform}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
});

// ---------------------------------------------------------------- what the answer used

const passageCache = new Map<string, Promise<Passage>>();
const sourceId = (s: CitedSource) => `${s.citation.attachmentKey}:${s.citation.chunk}:${s.citation.revision ?? ""}`;
/** The lookup refused the passage: the paper was re-indexed after the answer (ApiError 409). */
const CHANGED = "changed" as const;
const isChanged = (error: unknown) => (error as { status?: number } | null)?.status === 409;
const snippet = (text: string) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > 220 ? `${flat.slice(0, 217)}…` : flat;
};

/** The passages an answer cites: label, page, section and a snippet, each one click from the PDF. */
function Sources({ text }: { text: string }) {
  const sources = useMemo(() => citationsIn(text), [text]);
  const { onCite, loadPassage, highlight } = useContext(LinkContext);
  const [open, setOpen] = useState(false);
  const [passages, setPassages] = useState<Record<string, Passage | typeof CHANGED | null>>({});
  const [highlighting, setHighlighting] = useState(false);
  const [highlightNote, setHighlightNote] = useState<string | null>(null);
  const highlightable = sources.filter((s) => s.citation.chunk !== null);

  const highlightAll = async () => {
    if (!highlight) return;
    setHighlighting(true);
    setHighlightNote(null);
    try {
      setHighlightNote(describeHighlights(await highlight(highlightable.map((s) => s.citation))));
    } catch (err) {
      setHighlightNote(`Could not highlight: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setHighlighting(false);
    }
  };

  useEffect(() => {
    if (!open || !loadPassage) return;
    let cancelled = false;
    for (const source of sources) {
      const { attachmentKey, chunk, revision } = source.citation;
      if (chunk === null || sourceId(source) in passages) continue;
      const key = sourceId(source);
      if (!passageCache.has(key)) passageCache.set(key, loadPassage(attachmentKey, chunk, revision));
      passageCache
        .get(key)!
        .then((p) => !cancelled && setPassages((all) => ({ ...all, [key]: p })))
        .catch((error: unknown) => {
          passageCache.delete(key);
          if (!cancelled) setPassages((all) => ({ ...all, [key]: isChanged(error) ? CHANGED : null }));
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open, sources, loadPassage]);

  if (sources.length === 0) return null;
  return (
    <details className="sources" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        What the answer used · {sources.length} passage{sources.length === 1 ? "" : "s"}
      </summary>
      <ol>
        {sources.map((s) => {
          const found = passages[sourceId(s)];
          const passage = found === CHANGED ? null : found;
          const body = (
            <>
              <span className="src-label">{s.label}</span>
              {passage?.section && <span className="src-section">{passage.section}</span>}
              {passage?.text && <span className="src-snippet">{snippet(passage.text)}</span>}
              {found === CHANGED && (
                <span className="src-changed">Re-indexed since this answer: the passage may have changed, so it opens at the page.</span>
              )}
            </>
          );
          return (
            <li key={sourceId(s)}>
              {onCite ? (
                <Pressable className="src" onPress={() => onCite(s.citation)} title="Open the PDF at this passage">
                  {body}
                </Pressable>
              ) : (
                <a className="src" href={resolveHref(s.href)} target="_blank" rel="noopener noreferrer" title="Open in Zotero">
                  {body}
                </a>
              )}
            </li>
          );
        })}
      </ol>
      {highlight && highlightable.length > 0 && (
        <div className="src-actions">
          <button type="button" className="src-highlight" onClick={() => void highlightAll()} disabled={highlighting}
            title="Add these passages to their PDFs as yellow highlights, tagged JüNA">
            {highlighting ? "Highlighting…" : "Highlight in PDF"}
          </button>
          {highlightNote && <span className="src-note">{highlightNote}</span>}
        </div>
      )}
    </details>
  );
}

function describeHighlights({ created, existing, missing, changed }: HighlightResult): string {
  const parts = [];
  if (created) parts.push(`${created} highlight${created === 1 ? "" : "s"} added`);
  if (existing) parts.push(`${existing} already there`);
  if (missing) parts.push(`${missing} not found in this library`);
  if (changed) parts.push(`${changed} left out: re-indexed since this answer`);
  return parts.length ? `${parts.join(", ")}.` : "Nothing to highlight.";
}

function SaveNoteButton({ question, answer, meta }: { question: string; answer: string; meta?: string }) {
  const { saveNote } = useContext(LinkContext);
  const [state, setState] = useState<"idle" | "saving" | "saved" | "failed">("idle");
  if (!saveNote) return null;
  return (
    <>
      <button
        type="button"
        className="msg-copy"
        disabled={state === "saving"}
        title={state === "failed" ? "Saving failed; try again" : "Save this answer as a Zotero note"}
        onClick={() => {
          setState("saving");
          saveNote(question, answer, meta)
            .then(() => setState("saved"))
            .catch(() => setState("failed"));
        }}
      >
        {state === "saving" ? "Saving…" : state === "saved" ? "Saved to note" : state === "failed" ? "Not saved" : "Save as note"}
      </button>
      {/* Outside the button and always present, so screen readers announce the result. */}
      <span className="jz-sr" role="status">
        {state === "saved" ? "Saved to note" : state === "failed" ? "Not saved" : ""}
      </span>
    </>
  );
}

function Steps({ steps, open }: { steps: Step[]; open: boolean }) {
  if (steps.length === 0) return null;
  const running = steps.filter((s) => !s.done).length;
  return (
    <details className="steps" open={open}>
      <summary>
        {running > 0 ? `Working · ${steps.length} step${steps.length === 1 ? "" : "s"}` : `Used ${steps.length} tool${steps.length === 1 ? "" : "s"}`}
      </summary>
      <ol>
        {steps.map((s) => (
          <li key={s.id} className={s.failed ? "failed" : s.done ? "done" : "running"}>
            <span className="step-mark" aria-hidden="true" />
            {s.label}
          </li>
        ))}
      </ol>
    </details>
  );
}

function CopyButton({ text }: { text: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const report = (next: "copied" | "failed") => {
    clearTimeout(timer.current);
    setState(next);
    timer.current = setTimeout(() => setState("idle"), 1500);
  };
  const message = state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "";
  return (
    <>
      <button
        type="button"
        className="msg-copy"
        title="Copy answer"
        onClick={() => {
          (navigator.clipboard?.writeText(text) ?? Promise.reject()).then(
            () => report("copied"),
            () => report("failed"),
          );
        }}
      >
        {message || "Copy"}
      </button>
      {/* Outside the button and always present, so screen readers announce the result. */}
      <span className="jz-sr" role="status">
        {message}
      </span>
    </>
  );
}

/** The assistant's question (e.g. how to continue a Deep research round): one button per option. */
function QuestionCard({ question, onAnswer }: { question: AskedQuestion; onAnswer?: (text: string) => void }) {
  return (
    <div className="ask-card" role="group" aria-label="The assistant is asking you">
      <div className="ask-text">{question.text}</div>
      {question.options.length > 0 && (
        <div className="ask-options">
          {question.options.map((option) => (
            // Not a <button>: inside Zotero a button stays one line tall, and an option can wrap.
            <Pressable key={option} className="ask-option" disabled={!onAnswer} onPress={() => onAnswer?.(option)}>
              {option}
            </Pressable>
          ))}
        </div>
      )}
      <div className="ask-hint">Or type your own answer in the message box below.</div>
    </div>
  );
}

interface MessageProps {
  message: UiMessage;
  /** The question an answer replies to (for Save as note). */
  question?: string;
  /** Activity line for the turn in progress; only passed to the streaming message. */
  activity?: string | null;
  /** Answer this message's question; given while it waits for one. */
  onAnswer?: (text: string) => void;
  /** Ask the same question again at the Deep level; given when worthwhile. */
  onGoDeeper?: () => void;
}

export const Message = memo(function Message({ message, activity, question, onAnswer, onGoDeeper }: MessageProps) {
  const text = messageText(message);
  const questions = message.questions ?? [];
  // The text before each question (its progress report) and after the last one (the rest of the run)
  // is shown around the cards, so every choice sits where it was made.
  const before = (i: number) =>
    messageText({ ...message, parts: message.parts.slice(questions[i - 1]?.partIndex ?? 0, questions[i]!.partIndex), pending: "" });
  const after = messageText({ ...message, parts: message.parts.slice(questions.at(-1)?.partIndex ?? 0) });
  const waiting = !!openQuestion(message);

  if (message.role === "user") {
    return (
      <div className="msg user">
        {message.images && message.images.length > 0 && (
          <div className="msg-images">
            {message.images.map((img, i) => (
              <img key={i} src={img.src} alt={img.name ?? "Attached image"} title={img.name} loading="lazy" />
            ))}
          </div>
        )}
        {text && <div className="bubble">{text}</div>}
      </div>
    );
  }

  const empty = !text && !message.error;
  return (
    <div className={`msg assistant${message.streaming ? " streaming" : ""}`}>
      <div className="avatar" aria-hidden="true">
        Z
      </div>
      <div className="body">
        <Steps steps={message.steps} open={!!message.streaming} />
        {questions.map((asked, i) => (
          <Fragment key={i}>
            {before(i) && <Markdown text={before(i)} />}
            {asked.answered !== undefined ? (
              <div className="ask-chosen">
                {asked.text}
                <br />
                You chose: <strong>{asked.answered}</strong>
              </div>
            ) : (
              !message.streaming && <QuestionCard question={asked} onAnswer={onAnswer} />
            )}
          </Fragment>
        ))}
        {after && <Markdown text={after} />}
        {message.streaming && (
          <div className="activity" role="status" aria-live="polite">
            <span className="dots" aria-hidden="true">
              <i />
              <i />
              <i />
            </span>
            {activity || (text ? "Writing…" : "Thinking…")}
          </div>
        )}
        {message.error && (
          <div className="msg-error" role="alert">
            <strong>Error.</strong> {message.error}
          </div>
        )}
        {!message.streaming && message.stopped && <div className="msg-note">Stopped.</div>}
        {!message.streaming && empty && !message.stopped && !waiting && <div className="msg-note">No answer was returned.</div>}
        {!message.streaming && message.unchecked && (
          <div className="msg-note unchecked">No paper or web page was read for this answer. Check its facts before you use them.</div>
        )}
        {!message.streaming && text && <Sources text={text} />}
        {!message.streaming && text && !waiting && (
          <div className="msg-actions">
            <CopyButton text={text} />
            <SaveNoteButton question={question ?? ""} answer={text} meta={message.meta} />
            {onGoDeeper && (
              <button
                type="button"
                className="msg-copy go-deeper"
                onClick={onGoDeeper}
                title="This answer used all of Balanced's searches. Ask the same question again at the Deep level."
              >
                Go deeper
              </button>
            )}
            {message.meta && <span className="msg-meta">{message.meta}</span>}
          </div>
        )}
      </div>
    </div>
  );
});
