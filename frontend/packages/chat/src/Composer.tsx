import {
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";

interface ComposerProps {
  /** The draft; the parent owns it so it can fill it in (e.g. a quoted selection). */
  value: string;
  onChange: (value: string) => void;
  onSubmit: (text: string) => void;
  onStop: () => void;
  /** Whether a question may be sent now (server ready). */
  ready: boolean;
  streaming: boolean;
  disabled?: boolean;
  placeholder: string;
  /** Context chips above the input: papers, images. */
  chips?: ReactNode;
  /** Controls under the input, left of Send: level, model, web, attach. */
  toolbar?: ReactNode;
  /** A menu floating above the box (@ papers, / commands). */
  popover?: ReactNode;
  /** The id of that menu's list while it is open, and of its highlighted option, for screen readers. */
  listId?: string;
  activeOptionId?: string;
  /** Shown under the box. */
  footer?: ReactNode;
  /** Why Send is off although there is text, e.g. an image the model cannot read. */
  blocked?: string | null;
  /** Images pasted or dropped. */
  onFiles?: (files: File[]) => void;
  /** Runs first on every key; return true when it handled the key (a popover's arrows). */
  onKey?: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** The caret moved or the text changed; for @ mentions. */
  onCaret?: (caret: number) => void;
  inputRef?: RefObject<HTMLTextAreaElement | null>;
  maxHeight?: number;
}

const imageFiles = (list: FileList | null | undefined): File[] =>
  Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));

export function Composer(props: ComposerProps) {
  const { value, ready, streaming, maxHeight = 240 } = props;
  const ownRef = useRef<HTMLTextAreaElement | null>(null);
  const input = props.inputRef ?? ownRef;

  // Grow with the content; re-measure when the width changes.
  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
    };
    fit();
    const observer = new ResizeObserver(() => {
      if (el.dataset.width !== String(el.clientWidth)) {
        el.dataset.width = String(el.clientWidth);
        fit();
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [value, props.disabled, props.placeholder, maxHeight, input]);

  const canSend = ready && !streaming && value.trim() !== "" && !props.blocked;

  const submit = () => {
    if (!canSend) return;
    props.onSubmit(value.trim());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method composes (Japanese, Chinese, Korean), Enter, the arrows and Escape are
    // its keys: they pick and confirm the characters, so neither a menu nor Send may take them.
    if (e.nativeEvent.isComposing) return;
    if (props.onKey?.(e)) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = imageFiles(e.clipboardData?.files);
    if (files.length && props.onFiles) {
      e.preventDefault();
      props.onFiles(files);
    }
  };

  const onDrop = (e: DragEvent<HTMLFormElement>) => {
    const files = imageFiles(e.dataTransfer?.files);
    if (files.length && props.onFiles) {
      e.preventDefault();
      props.onFiles(files);
    }
  };

  const caret = () => props.onCaret?.(input.current?.selectionStart ?? value.length);

  return (
    <div className="composer-wrap">
      {props.popover}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        onDragOver={(e) => {
          if (props.onFiles && Array.from(e.dataTransfer?.types ?? []).includes("Files")) e.preventDefault();
        }}
        onDrop={onDrop}
      >
        {props.chips && <div className="composer-chips">{props.chips}</div>}
        <textarea
          ref={input}
          rows={1}
          value={value}
          placeholder={props.placeholder}
          onChange={(e) => {
            props.onChange(e.target.value);
            props.onCaret?.(e.target.selectionStart ?? e.target.value.length);
          }}
          onKeyDown={onKeyDown}
          onKeyUp={(e) => {
            if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") caret();
          }}
          onClick={caret}
          onPaste={onPaste}
          disabled={props.disabled}
          aria-label="Message"
          aria-autocomplete={props.listId ? "list" : undefined}
          aria-controls={props.listId}
          aria-activedescendant={props.activeOptionId}
        />
        <div className="composer-bar">
          <div className="composer-tools">{props.toolbar}</div>
          {streaming ? (
            <button type="button" className="send stop" onClick={props.onStop} title="Stop" aria-label="Stop">
              <span className="stop-square" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="submit"
              className="send"
              disabled={!canSend}
              title={props.blocked ?? "Send"}
              aria-label="Send"
            >
              <span aria-hidden="true">↑</span>
            </button>
          )}
        </div>
      </form>
      {props.blocked && <div className="composer-blocked">{props.blocked}</div>}
      {props.footer && <div className="composer-hint">{props.footer}</div>}
    </div>
  );
}
