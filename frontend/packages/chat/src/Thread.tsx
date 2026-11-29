import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Message } from "./Message.tsx";
import { messageText, pendingQuestion, type UiMessage } from "./transcript.ts";

/** The question an answer replies to. */
function questionBefore(messages: UiMessage[], index: number): string {
  for (let i = index - 1; i >= 0; i--) if (messages[i].role === "user") return messageText(messages[i]);
  return "";
}

interface ThreadProps {
  messages: UiMessage[];
  /** Activity line of the turn in progress. */
  activity: string | null;
  loading: boolean;
  loadError: string | null;
  /** Shown when there are no messages yet. */
  empty: ReactNode;
  /** Changing it (a newly opened chat) starts at the bottom again. */
  resetKey?: string | null;
  /** Answer the question the assistant is waiting on. */
  onAnswer?: (text: string) => void;
  /** Whether to offer "Go deeper" under an answer, and what it does (with the question answered). */
  canGoDeeper?: (message: UiMessage) => boolean;
  onGoDeeper?: (question: string) => void;
}

/** The scrolling message list. Follows the answer while the reader is at the bottom. */
export function Thread({
  messages,
  activity,
  loading,
  loadError,
  empty,
  resetKey,
  onAnswer,
  canGoDeeper,
  onGoDeeper,
}: ThreadProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const count = useRef(messages.length);

  const onScroll = () => {
    const el = scroller.current;
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  useLayoutEffect(() => {
    // A question just sent always scrolls into view.
    if (messages.length > count.current && messages.slice(count.current).some((m) => m.role === "user")) {
      stick.current = true;
    }
    count.current = messages.length;
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages, activity]);

  useEffect(() => {
    stick.current = true;
  }, [resetKey]);

  const lastIndex = messages.length - 1;
  const asking = pendingQuestion(messages);

  return (
    <div className="thread" ref={scroller} onScroll={onScroll}>
      <div className="thread-inner">
        {loading ? (
          <div className="placeholder muted">Loading conversation…</div>
        ) : loadError ? (
          <div className="placeholder error">{loadError}</div>
        ) : messages.length === 0 ? (
          empty
        ) : (
          messages.map((m, i) => {
            const question = m.role === "assistant" ? questionBefore(messages, i) : undefined;
            return (
              <Message
                key={m.id}
                message={m}
                question={question}
                activity={i === lastIndex && m.streaming ? activity : undefined}
                onAnswer={m === asking ? onAnswer : undefined}
                onGoDeeper={onGoDeeper && canGoDeeper?.(m) && question ? () => onGoDeeper(question) : undefined}
              />
            );
          })
        )}
      </div>
    </div>
  );
}
