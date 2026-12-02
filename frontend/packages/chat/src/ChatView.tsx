// The whole chat: header (new, history, export, delete), the thread, quick actions and the
// composer with papers, images, thinking level, model and web search. Hosts (the Zotero
// panel, the Zotero window, the web app) supply the scope, the context and the chrome around it.

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import {
  describeError,
  type ChatOptions,
  type Client,
  type ItemRow,
  type Level,
  type ThreadContext,
  type ThreadRow,
} from "@juena-zotero/client";
import { isTemplate, type QuickAction } from "./actions.ts";
import { Composer } from "./Composer.tsx";
import { Icon } from "./Icon.tsx";
import { ACCEPT_ATTRIBUTE, imageName, isAcceptedImage, prepareImage } from "./images.ts";
import { moveFocus } from "./keys.ts";
import type { PrefStore } from "./prefs.ts";
import { Thread } from "./Thread.tsx";
import {
  canGoDeeper,
  exportFilename,
  lastQuestion,
  relativeTime,
  titleFrom,
  toMarkdown,
  type UiMessage,
} from "./transcript.ts";
import {
  DEFAULT_LEVELS,
  MAX_IMAGES,
  buildTurn,
  formatContext,
  isLevel,
  mentionAt,
  pickModel,
  removeMention,
  scopeFor,
  slashQuery,
  withQuote,
  type BaseScope,
  type ExtraPaper,
} from "./turn.ts";
import type { ChatController, SendOptions } from "./useChat.ts";

export interface Exporter {
  copy: (text: string) => Promise<void>;
  save: (filename: string, text: string) => Promise<void>;
}

/** The browser's way: the clipboard, and a download link. */
export const browserExporter: Exporter = {
  copy: (text) => navigator.clipboard.writeText(text),
  save: async (filename, text) => {
    const url = URL.createObjectURL(new Blob([text], { type: "text/markdown" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
};

export interface ChatViewProps {
  client: Client;
  chat: ChatController;
  ready: boolean;
  options: ChatOptions | null;
  /** Which history list new chats join. */
  context: ThreadContext;
  /** The host's scope, read when a message is sent (so the page is the one in view). */
  base: () => BaseScope;
  /** Chip for the host's paper or collection; null for the whole library. */
  baseChip: { label: string; title?: string } | null;
  prefs: PrefStore;
  variant?: "panel" | "wide";
  intro: ReactNode;
  actions: QuickAction[];
  placeholder: string;
  /** Notes between the header and the thread (offline, setup, indexing). */
  notices?: ReactNode;
  /** Show the header bar (the web app keeps its own). */
  header?: boolean;
  /** Before the chat's buttons: mode switch, title. */
  headerStart?: ReactNode;
  /** After them: open in window, settings, index progress. */
  headerEnd?: ReactNode;
  /** A History menu of this context's chats. */
  history?: boolean;
  /** Once ready, open this chat, or else (with `autoOpenLatest`) the context's newest. */
  initialThreadId?: string | null;
  autoOpenLatest?: boolean;
  exporter?: Exporter;
  /**
   * A selection to quote into the draft; a new `seq` each time. With `prompt` (Explain, Define,
   * Translate) the quote and the prompt are sent right away.
   */
  quote?: { text: string; seq: number; prompt?: string } | null;
  /** Save the whole chat as a Zotero note (the plugin). */
  onSaveChatNote?: (title: string, messages: UiMessage[]) => Promise<void>;
  /** A chat was created, deleted or answered. */
  onThreadsChanged?: () => void;
  composerFooter?: ReactNode;
}

interface Attached {
  localId: string;
  name: string;
  preview: string;
  status: "uploading" | "ready" | "error";
  uploadId?: string;
  error?: string;
}

interface Mention {
  query: string;
  start: number;
  caret: number;
}

let attachSeq = 0;

const MENU_ITEM = '[role="menuitem"]';

/**
 * A menu button's menu. A click outside, Escape or focus moving elsewhere closes it, and Escape from
 * inside returns focus to the button. Opened from the keyboard (Enter, Space or ↓), focus moves to
 * the first item; ↑ ↓ Home End then move between the items.
 */
function useMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement | null>(null);
  const button = useRef<HTMLButtonElement | null>(null);
  const enter = useRef(false);
  const buttonId = useId();

  useEffect(() => {
    if (!open) return;
    const doc = wrap.current?.ownerDocument ?? document;
    const inside = (node: EventTarget | null) => !!wrap.current?.contains(node as Node);
    const onDown = (e: MouseEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onFocus = (e: FocusEvent) => {
      if (!inside(e.target)) setOpen(false);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (inside(doc.activeElement)) button.current?.focus();
      setOpen(false);
    };
    doc.addEventListener("mousedown", onDown);
    doc.addEventListener("focusin", onFocus);
    doc.addEventListener("keydown", onKey);
    return () => {
      doc.removeEventListener("mousedown", onDown);
      doc.removeEventListener("focusin", onFocus);
      doc.removeEventListener("keydown", onKey);
    };
  }, [open]);

  // A keyboard open enters the menu as soon as it has an item (History loads its items).
  useEffect(() => {
    if (!open || !enter.current) return;
    const first = wrap.current?.querySelector<HTMLElement>(MENU_ITEM);
    if (!first) return;
    enter.current = false;
    first.focus();
  });

  return {
    open,
    wrap,
    button,
    buttonId,
    /** The button's click; a click from the keyboard (detail 0) also enters the menu. */
    toggle: (e: ReactMouseEvent) => {
      enter.current = !open && e.detail === 0;
      setOpen(!open);
    },
    /** ↓ on the button opens the menu if needed and enters it. */
    onButtonKey: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== "ArrowDown") return;
      e.preventDefault();
      if (open) {
        wrap.current?.querySelector<HTMLElement>(MENU_ITEM)?.focus();
      } else {
        enter.current = true;
        setOpen(true);
      }
    },
    onMenuKey: (e: KeyboardEvent<HTMLElement>) => void moveFocus(e, MENU_ITEM, "vertical"),
    /** After a command: close, with focus back on the button. */
    done: () => {
      button.current?.focus();
      setOpen(false);
    },
  };
}

export function ChatView(props: ChatViewProps) {
  const { client, chat, ready, options, prefs, context } = props;
  const variant = props.variant ?? "wide";
  const input = useRef<HTMLTextAreaElement | null>(null);
  const listId = useId();
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState<string | null>(null);

  // ------------------------------------------------------------ level, model, web
  const levels = options?.levels?.length ? options.levels : DEFAULT_LEVELS;
  const [level, setLevelState] = useState<Level>(() => {
    const saved = prefs.get("level");
    return isLevel(saved) ? saved : "balanced";
  });
  const webAvailable = !!options?.web_search;
  const [webOn, setWebOn] = useState(() => prefs.get("web") === "1");
  const [savedModel, setSavedModel] = useState<string | null>(() => prefs.get("model"));
  const models = options?.models.filter((m) => m.available) ?? [];
  const model = options ? pickModel(options.models, savedModel, options.default_model) : null;
  const modelInfo = options?.models.find((m) => m.id === model) ?? null;

  const setLevel = (next: Level) => {
    setLevelState(next);
    prefs.set("level", next);
    // Deep may go to the web when the library falls short.
    if (next === "deep" && webAvailable && !webOn) setWeb(true);
  };
  const setWeb = (on: boolean) => {
    setWebOn(on);
    prefs.set("web", on ? "1" : "0");
  };
  const setModel = (id: string) => {
    setSavedModel(id);
    prefs.set("model", id);
  };
  const webActive = webAvailable && webOn && level !== "quick";

  // ------------------------------------------------------------ papers and images in this question
  const [includeBase, setIncludeBase] = useState(true);
  const [extras, setExtras] = useState<ExtraPaper[]>([]);
  const [images, setImages] = useState<Attached[]>([]);
  const fileInput = useRef<HTMLInputElement | null>(null);

  // Revoke image previews when the chat goes away.
  const imagesRef = useRef(images);
  imagesRef.current = images;
  useEffect(() => () => imagesRef.current.forEach((i) => URL.revokeObjectURL(i.preview)), []);

  const addFiles = (files: File[]) => {
    const accepted = files.filter(isAcceptedImage).slice(0, Math.max(0, MAX_IMAGES - images.length));
    if (files.length && !accepted.length) {
      setNotice(images.length >= MAX_IMAGES ? `At most ${MAX_IMAGES} images per question.` : "Only PNG, JPEG and WebP images can be attached.");
      return;
    }
    for (const [index, file] of accepted.entries()) {
      const item: Attached = {
        localId: `img-${attachSeq++}`,
        name: imageName(file, images.length + index),
        preview: URL.createObjectURL(file),
        status: "uploading",
      };
      setImages((list) => [...list, item]);
      void (async () => {
        try {
          const prepared = await prepareImage(file, input.current?.ownerDocument ?? document);
          const uploaded = await client.uploadImage(prepared, item.name);
          if (!imagesRef.current.some((i) => i.localId === item.localId)) {
            void client.discardUpload(uploaded.id).catch(() => undefined); // removed while it uploaded
            return;
          }
          setImages((list) => list.map((i) => (i.localId === item.localId ? { ...i, status: "ready", uploadId: uploaded.id } : i)));
        } catch (e) {
          setImages((list) =>
            list.map((i) => (i.localId === item.localId ? { ...i, status: "error", error: describeError(e) } : i)),
          );
        }
      })();
    }
  };

  // A new chat (from here or from the host) starts without the previous chat's papers.
  useEffect(() => {
    if (chat.threadId) return;
    setExtras([]);
    setIncludeBase(true);
  }, [chat.threadId]);

  const removeImage = (localId: string) => {
    const gone = images.find((i) => i.localId === localId);
    if (gone) {
      URL.revokeObjectURL(gone.preview);
      // Already uploaded: off the disk too (one still uploading goes when its upload ends).
      if (gone.uploadId) void client.discardUpload(gone.uploadId).catch(() => undefined);
    }
    setImages((list) => list.filter((i) => i.localId !== localId));
  };

  // ------------------------------------------------------------ @ papers and / commands
  const [mention, setMention] = useState<Mention | null>(null);
  const [results, setResults] = useState<ItemRow[]>([]);
  const [searching, setSearching] = useState(false);
  const [active, setActive] = useState(0);
  const slash = mention ? null : slashQuery(draft);
  const slashActions = useMemo(() => {
    if (slash === null) return [];
    return props.actions.filter(
      (a) => (!a.needsImage || images.length > 0) && (a.id.includes(slash) || a.label.toLowerCase().includes(slash)),
    );
  }, [slash, props.actions, images.length]);

  const onCaret = (caret: number) => {
    const text = input.current?.value ?? draft;
    const found = mentionAt(text, caret);
    setMention(found ? { ...found, caret } : null);
  };

  useEffect(() => {
    if (!mention || mention.query.length < 1 || !ready) {
      setResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(() => {
      client
        .searchItems(mention.query, { limit: 12 })
        .then((r) => {
          if (cancelled) return;
          const taken = new Set([...extras.map((e) => e.key), props.base().itemKey ?? ""]);
          setResults(r.items.filter((it) => !taken.has(it.key)).slice(0, 8));
          setActive(0);
        })
        .catch(() => !cancelled && setResults([]))
        .finally(() => !cancelled && setSearching(false));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [mention?.query, ready]);

  const choosePaper = (item: ItemRow) => {
    if (!mention) return;
    setExtras((list) => [...list, { key: item.key, label: item.label, title: item.title }]);
    setDraft((d) => removeMention(d, mention.start, mention.caret));
    setMention(null);
    input.current?.focus();
  };

  const chooseAction = (action: QuickAction) => {
    setDraft(action.prompt);
    setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
  };

  const menuItems = mention ? results.length : slashActions.length;
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    // Up in an empty box brings back the last question.
    if (e.key === "ArrowUp" && draft === "" && !mention) {
      const last = lastQuestion(chat.messages);
      if (last) {
        e.preventDefault();
        setDraft(last);
        return true;
      }
    }
    if (!(mention || slash !== null)) return false;
    if (e.key === "Escape") {
      setMention(null);
      if (slash !== null) setDraft("");
      return true;
    }
    if (menuItems === 0) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (i + (e.key === "ArrowDown" ? 1 : menuItems - 1)) % menuItems);
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      if (mention) choosePaper(results[active] ?? results[0]);
      else chooseAction(slashActions[active] ?? slashActions[0]);
      return true;
    }
    return false;
  };

  // ------------------------------------------------------------ quoting a selection
  useEffect(() => {
    if (!props.quote) return;
    if (props.quote.prompt) {
      if (ready && !chat.streaming) {
        send(`${withQuote("", props.quote.text)}${props.quote.prompt}`);
        return;
      }
      setDraft(`${withQuote("", props.quote.text)}${props.quote.prompt}`);
      return;
    }
    setDraft((d) => withQuote(d, props.quote!.text));
    setTimeout(() => {
      const el = input.current;
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }, 0);
  }, [props.quote?.seq]);

  // ------------------------------------------------------------ open a chat once ready
  const opened = useRef(false);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  useEffect(() => {
    if (!ready || opened.current) return;
    opened.current = true;
    if (props.initialThreadId) {
      void chat.openChat(props.initialThreadId);
      return;
    }
    if (!props.autoOpenLatest) return;
    client
      .listThreads(context)
      .then((rows) => {
        const current = chatRef.current;
        if (rows[0] && !current.threadId && current.messages.length === 0) void current.openChat(rows[0].thread_id);
      })
      .catch(() => undefined);
  }, [ready]);

  // ------------------------------------------------------------ sending
  const uploading = images.some((i) => i.status === "uploading");
  const asking = chat.asking;
  const blocked = uploading
    ? "Wait until the images are uploaded."
    : asking && images.length > 0
      ? "Answer the question above first; attach images to your next question."
      : images.length > 0 && modelInfo && !modelInfo.vision
        ? `${modelInfo.label} cannot read images; choose a model without “no images”.`
        : null;

  /** What a message is sent with: its scope, level, web, images and model. */
  const sendOptions = (forLevel: Level, imageIds: string[]): SendOptions => {
    const levelLabel = levels.find((l) => l.id === forLevel)?.label ?? forLevel;
    return {
      turn: buildTurn(context, scopeFor(props.base(), includeBase, extras), forLevel, webActive && forLevel !== "quick", imageIds),
      ...(options && model ? { provider: options.provider, model } : {}),
      meta: modelInfo ? `${levelLabel} · ${modelInfo.label}` : levelLabel,
    };
  };

  /** Answer the question the assistant is waiting on (from a card button or the message box). */
  const answer = (text: string) => {
    if (!ready || chat.streaming || !asking) return;
    void chat.answer(text, sendOptions(asking.level ?? level, []));
    setDraft("");
    setNotice(null);
  };

  /** Ask a question again at the Deep level, whatever the level selected now. */
  const goDeeper = (question: string) => {
    if (!ready || chat.streaming || asking) return;
    void chat.send(question, sendOptions("deep", []));
  };

  const send = (text: string) => {
    if (asking) {
      if (!blocked) answer(text);
      return;
    }
    if (!ready || chat.streaming || blocked) return;
    const ready_ = images.filter((i) => i.status === "ready" && i.uploadId);
    void chat.send(text, {
      ...sendOptions(level, ready_.map((i) => i.uploadId!)),
      images: ready_.map((i) => ({ src: client.uploadUrl(i.uploadId!), name: i.name })),
    });
    setDraft("");
    setMention(null);
    images.forEach((i) => URL.revokeObjectURL(i.preview));
    setImages([]);
    setNotice(null);
  };

  const runAction = (action: QuickAction) => (isTemplate(action) ? chooseAction(action) : send(action.prompt));

  // ------------------------------------------------------------ header actions
  const [confirmDelete, setConfirmDelete] = useState(false);
  const trash = useRef<HTMLButtonElement | null>(null);
  const confirmId = useId();
  const title = useMemo(() => {
    const first = chat.messages.find((m) => m.role === "user");
    return first ? titleFrom(first.parts.join(" ")) : "JüNA chat";
  }, [chat.messages]);

  const newChat = () => {
    chat.newChat();
    setConfirmDelete(false);
    setNotice(null);
    input.current?.focus();
  };

  const deleteChat = async () => {
    setConfirmDelete(false);
    try {
      await chat.remove();
      props.onThreadsChanged?.();
    } catch (e) {
      setNotice(`Could not delete this chat: ${describeError(e)}`);
    }
    // The Delete button is gone and the chat with it: carry on in the message box.
    input.current?.focus();
  };

  const cancelDelete = () => {
    setConfirmDelete(false);
    trash.current?.focus();
  };

  const exporter = props.exporter ?? browserExporter;
  const exportAs = async (how: "copy" | "save" | "note") => {
    const md = toMarkdown(title, chat.messages);
    try {
      if (how === "note") {
        await props.onSaveChatNote?.(title, chat.messages);
        setNotice("Saved the chat to a Zotero note.");
      } else if (how === "copy") {
        await exporter.copy(md);
        setNotice("Copied the chat as Markdown.");
      } else {
        await exporter.save(exportFilename(title), md);
      }
    } catch (e) {
      setNotice(`Export failed: ${describeError(e)}`);
    }
  };

  // ------------------------------------------------------------ view
  const visibleActions = props.actions.filter(
    (a) => (!a.needsImage || images.length > 0) && (!a.needsPapers || extras.length > 0 || context.kind === "library"),
  );
  const welcome = (
    <div className="jz-welcome">
      {props.intro}
      {visibleActions.length > 0 && (
        <div className="jz-actions">
          {visibleActions.map((a) => (
            <button key={a.id} type="button" disabled={!ready} onClick={() => runAction(a)} title={a.prompt}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const chips =
    props.baseChip || extras.length > 0 || images.length > 0 ? (
      <>
        {props.baseChip && includeBase && (
          <span className="jz-chip paper" title={props.baseChip.title ?? props.baseChip.label}>
            <span className="jz-chip-label">{props.baseChip.label}</span>
            <button type="button" onClick={() => setIncludeBase(false)} aria-label="Leave out of this question">
              <Icon name="close" size={12} />
            </button>
          </span>
        )}
        {props.baseChip && !includeBase && (
          <button type="button" className="jz-chip off" onClick={() => setIncludeBase(true)} title="Ask about it again">
            + {props.baseChip.label}
          </button>
        )}
        {extras.map((p) => (
          <span key={p.key} className="jz-chip paper" title={p.title}>
            <span className="jz-chip-label">{p.label}</span>
            <button
              type="button"
              onClick={() => setExtras((list) => list.filter((x) => x.key !== p.key))}
              aria-label={`Remove ${p.label}`}
            >
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
        {images.map((img) => (
          <span key={img.localId} className={`jz-chip image ${img.status}`} title={img.error ?? img.name}>
            <img src={img.preview} alt={img.name} />
            {img.status === "uploading" && <span className="jz-chip-spin" aria-label="Uploading" />}
            {img.status === "error" && <span className="jz-chip-error">!</span>}
            <button type="button" onClick={() => removeImage(img.localId)} aria-label={`Remove ${img.name}`}>
              <Icon name="close" size={12} />
            </button>
          </span>
        ))}
      </>
    ) : null;

  const toolbar = (
    <>
      <div
        className="jz-levels"
        role="radiogroup"
        aria-label="Thinking level"
        onKeyDown={(e) => moveFocus(e, '[role="radio"]')?.click()}
      >
        {levels.map((l) => (
          <button
            key={l.id}
            type="button"
            role="radio"
            aria-checked={level === l.id}
            tabIndex={level === l.id ? 0 : -1}
            className={level === l.id ? "on" : ""}
            title={l.hint}
            onClick={() => setLevel(l.id)}
          >
            {l.label}
          </button>
        ))}
      </div>
      {models.length > 0 && model && (
        <select
          className="jz-model"
          value={model}
          onChange={(e) => setModel(e.target.value)}
          title={modelInfo ? `${modelInfo.label} · ${formatContext(modelInfo.context)} tokens` : "Model"}
          aria-label="Model"
        >
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label} · {formatContext(m.context)}
              {m.vision ? "" : " · no images"}
            </option>
          ))}
        </select>
      )}
      <button
        type="button"
        className={`jz-tool${webActive ? " on" : ""}`}
        aria-pressed={webActive}
        disabled={!webAvailable || level === "quick"}
        title={
          !webAvailable
            ? "Web search needs a Tavily API key in Settings"
            : level === "quick"
              ? "Quick answers do not search the web"
              : webActive
                ? "Web search on: used when your library falls short"
                : "Web search off"
        }
        onClick={() => setWeb(!webOn)}
      >
        <Icon name="globe" size={14} />
        <span className="jz-tool-label">Web</span>
      </button>
      <button
        type="button"
        className="jz-tool"
        title="Attach images (or paste or drop them)"
        disabled={images.length >= MAX_IMAGES}
        onClick={() => fileInput.current?.click()}
      >
        <Icon name="clip" size={14} />
      </button>
      <button
        type="button"
        className="jz-tool"
        title="Add a paper from your library (or type @)"
        onClick={() => {
          setDraft((d) => (d && !/\s$/.test(d) ? `${d} @` : `${d}@`));
          setTimeout(() => {
            const el = input.current;
            if (!el) return;
            el.focus();
            el.setSelectionRange(el.value.length, el.value.length);
            onCaret(el.value.length);
          }, 0);
        }}
      >
        <Icon name="at" size={14} />
      </button>
      <input
        ref={fileInput}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        multiple
        hidden
        onChange={(e) => {
          addFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
    </>
  );

  // The message box keeps focus while this list is open; it points screen readers at the
  // highlighted option instead.
  const popoverOpen = !!mention || (slash !== null && slashActions.length > 0);
  const optionId = (i: number) => `${listId}-${i}`;
  const popover = popoverOpen ? (
    <div className="jz-popover" role="listbox" id={listId} aria-label={mention ? "Papers" : "Actions"}>
      {mention ? (
        mention.query.length < 1 ? (
          <div className="jz-popover-hint">Type to search your library for a paper to add…</div>
        ) : results.length === 0 ? (
          <div className="jz-popover-hint">{searching ? "Searching…" : `No item matches “${mention.query}”.`}</div>
        ) : (
          results.map((it, i) => (
            <button
              key={it.key}
              id={optionId(i)}
              type="button"
              tabIndex={-1}
              role="option"
              aria-selected={i === active}
              className={i === active ? "active" : ""}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choosePaper(it)}
            >
              <span className={`dot ${it.indexed ? "on" : it.attachment_key ? "off" : "none"}`} />
              <span className="jz-popover-main">{it.title || it.label}</span>
              <span className="jz-popover-side">{it.label}</span>
            </button>
          ))
        )
      ) : (
        slashActions.map((a, i) => (
          <button
            key={a.id}
            id={optionId(i)}
            type="button"
            tabIndex={-1}
            role="option"
            aria-selected={i === active}
            className={i === active ? "active" : ""}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => chooseAction(a)}
          >
            <span className="jz-popover-main">/{a.id}</span>
            <span className="jz-popover-side">{a.label}</span>
          </button>
        ))
      )}
    </div>
  ) : null;

  return (
    <div className={`jz-chat jz-view ${variant}`}>
      {props.header !== false && (
        <div className="jz-chat-head">
          {props.headerStart}
          <span className="jz-spacer" />
          <button type="button" className="jz-icon-btn" onClick={newChat} title="New chat" aria-label="New chat">
            <Icon name="plus" />
          </button>
          {props.history && <HistoryMenu client={client} context={context} chat={chat} ready={ready} />}
          <ExportMenu
            disabled={chat.messages.length === 0}
            onExport={(how) => void exportAs(how)}
            canSaveNote={!!props.onSaveChatNote}
          />
          <button
            ref={trash}
            type="button"
            className="jz-icon-btn"
            onClick={() => setConfirmDelete(true)}
            disabled={!chat.threadId || chat.streaming}
            title="Delete this chat"
            aria-label="Delete this chat"
          >
            <Icon name="trash" />
          </button>
          {props.headerEnd}
        </div>
      )}
      {confirmDelete && (
        <div className="jz-confirm" role="alertdialog" aria-labelledby={confirmId}>
          <span id={confirmId}>Delete this chat? This cannot be undone.</span>
          <button type="button" className="jz-btn danger" onClick={() => void deleteChat()}>
            Delete
          </button>
          {/* Focus starts on the safe choice. */}
          <button type="button" className="jz-btn" autoFocus onClick={cancelDelete}>
            Cancel
          </button>
        </div>
      )}
      {props.notices}
      {/* Always present, so screen readers announce a notice when it appears. */}
      <div role="status">
        {notice && (
          <div className="jz-note info">
            {notice}{" "}
            <button type="button" className="jz-link" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
      </div>
      <Thread
        messages={chat.messages}
        activity={chat.activity}
        loading={chat.loading}
        loadError={chat.loadError}
        empty={welcome}
        resetKey={chat.threadId}
        onAnswer={ready && !chat.streaming ? answer : undefined}
        canGoDeeper={(m) => canGoDeeper(m, levels)}
        onGoDeeper={ready && !chat.streaming && !asking ? goDeeper : undefined}
      />
      <Composer
        value={draft}
        onChange={setDraft}
        onSubmit={send}
        onStop={chat.stop}
        ready={ready}
        streaming={chat.streaming}
        disabled={!ready}
        placeholder={asking ? "Type your own answer, or pick an option above…" : props.placeholder}
        chips={chips}
        toolbar={toolbar}
        popover={popover}
        listId={popoverOpen ? listId : undefined}
        activeOptionId={popoverOpen && active < menuItems ? optionId(active) : undefined}
        footer={props.composerFooter}
        blocked={draft.trim() ? blocked : null}
        onFiles={addFiles}
        onKey={onKey}
        onCaret={onCaret}
        inputRef={input}
        maxHeight={variant === "panel" ? 160 : 240}
      />
    </div>
  );
}

// ---------------------------------------------------------------- header menus

function HistoryMenu({
  client,
  context,
  chat,
  ready,
}: {
  client: Client;
  context: ThreadContext;
  chat: ChatController;
  ready: boolean;
}) {
  const menu = useMenu();
  const [rows, setRows] = useState<ThreadRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const label = context.kind === "paper" ? "Earlier chats about this paper" : "Earlier library chats";

  // Each opening, by click or by ↓, lists the chats afresh.
  useEffect(() => {
    if (!menu.open) return;
    setError(null);
    client
      .listThreads(context)
      .then(setRows)
      .catch((e) => setError(describeError(e)));
  }, [menu.open]);

  return (
    <div className="jz-menu-wrap" ref={menu.wrap}>
      <button
        ref={menu.button}
        id={menu.buttonId}
        type="button"
        className={`jz-icon-btn${menu.open ? " on" : ""}`}
        onClick={menu.toggle}
        onKeyDown={menu.onButtonKey}
        disabled={!ready}
        title={label}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu.open}
      >
        <Icon name="history" />
      </button>
      {menu.open && (
        <div className="jz-menu history" role="menu" aria-labelledby={menu.buttonId} onKeyDown={menu.onMenuKey}>
          {error ? (
            <div className="jz-menu-hint error">{error}</div>
          ) : rows === null ? (
            <div className="jz-menu-hint">Loading…</div>
          ) : rows.length === 0 ? (
            <div className="jz-menu-hint">No earlier chats {context.kind === "paper" ? "about this paper" : "yet"}.</div>
          ) : (
            rows.map((r) => (
              <button
                key={r.thread_id}
                type="button"
                role="menuitem"
                tabIndex={-1}
                className={r.thread_id === chat.threadId ? "active" : ""}
                onClick={() => {
                  menu.done();
                  void chat.openChat(r.thread_id);
                }}
              >
                <span className="jz-menu-main">{r.title || "New chat"}</span>
                <span className="jz-menu-side">{relativeTime(r.updated_at)}</span>
              </button>
            ))
          )}
        </div>
      )}
    </div>
  );
}

function ExportMenu({
  disabled,
  onExport,
  canSaveNote,
}: {
  disabled: boolean;
  onExport: (how: "copy" | "save" | "note") => void;
  canSaveNote: boolean;
}) {
  const menu = useMenu();
  const item = (how: "copy" | "save" | "note", text: string) => (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      onClick={() => {
        menu.done();
        onExport(how);
      }}
    >
      {text}
    </button>
  );
  return (
    <div className="jz-menu-wrap" ref={menu.wrap}>
      <button
        ref={menu.button}
        id={menu.buttonId}
        type="button"
        className={`jz-icon-btn${menu.open ? " on" : ""}`}
        onClick={menu.toggle}
        onKeyDown={menu.onButtonKey}
        disabled={disabled}
        title="Export this chat"
        aria-label="Export this chat"
        aria-haspopup="menu"
        aria-expanded={menu.open}
      >
        <Icon name="download" />
      </button>
      {menu.open && (
        <div className="jz-menu" role="menu" aria-labelledby={menu.buttonId} onKeyDown={menu.onMenuKey}>
          {item("copy", "Copy as Markdown")}
          {item("save", "Save as Markdown…")}
          {canSaveNote && item("note", "Save chat as note")}
        </div>
      )}
    </div>
  );
}
