import { relativeTime } from "./transcript.ts";

export interface ChatListEntry {
  thread_id: string;
  title: string;
  updated_at: string;
}

/** A list of chats, newest first; the open one highlighted. */
export function ChatList({
  chats,
  activeThreadId,
  onOpen,
  ready,
  empty = "No chats yet.",
}: {
  chats: ChatListEntry[];
  activeThreadId: string | null;
  onOpen: (threadId: string) => void;
  ready: boolean;
  empty?: string;
}) {
  if (chats.length === 0) {
    return <p className="jz-lib muted small pad">{ready ? empty : "History appears once JüNA is set up."}</p>;
  }
  return (
    <ul className="jz-lib chat-list">
      {chats.map((c) => (
        <li key={c.thread_id}>
          <button
            type="button"
            className={c.thread_id === activeThreadId ? "active" : ""}
            onClick={() => onOpen(c.thread_id)}
            disabled={!ready}
            title={c.title}
          >
            <span className="chat-title">{c.title || "New chat"}</span>
            <span className="chat-time">{relativeTime(c.updated_at)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
