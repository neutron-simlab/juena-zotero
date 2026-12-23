import { useCallback, useEffect, useRef, useState } from "react";
import {
  describeError,
  isAbortError,
  newThreadId,
  type ChatSummary,
  type Client,
  type StreamEvent,
  type TurnBody,
} from "@juena-zotero/client";
import {
  answerQuestion,
  askedQuestion,
  fromHistory,
  openQuestion,
  pendingQuestion,
  prettyTool,
  titleFrom,
  uid,
  withPendingQuestion,
  type HistoryOptions,
  type Step,
  type UiImage,
  type UiMessage,
} from "./transcript.ts";

export type ChatClient = Pick<
  Client,
  "createChat" | "nameChat" | "getChat" | "streamChat" | "resumeChat" | "getPendingInterrupt" | "setTurn" | "deleteChat"
>;

/** Per-message extras: what the message is about, the model, and what to show with it. */
export interface SendOptions {
  /** Sent with `PUT /zotero/threads/{id}/turn` before the message. */
  turn?: TurnBody;
  provider?: string;
  model?: string;
  /** Shown in the question's bubble. */
  images?: UiImage[];
  /** Shown under the answer, e.g. "Deep · DeepSeek V4.1 Flash". */
  meta?: string;
}

export interface UseChatOptions {
  client: ChatClient;
  /** How history messages show images and model names. */
  history?: HistoryOptions;
  /** A new thread was created on the server (the first question of a new chat). */
  onChatCreated?: (chat: ChatSummary) => void;
  /** A turn ended, however it ended. */
  onTurnEnd?: () => void;
  /** The chat got its name, some seconds after its first answer. */
  onChatNamed?: () => void;
  /** A turn failed with an error other than Stop. */
  onError?: (err: unknown) => void;
}

/**
 * One conversation: its messages, the streaming answer and its activity line.
 * Every host drives its chat through this; what a message is about travels in `send`.
 */
export function useChat(options: UseChatOptions) {
  const opts = useRef(options);
  opts.current = options;

  const [threadId, setThreadId] = useState<string | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [activity, setActivity] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  // The thread whose history is being loaded, so a slow load cannot overwrite a newer choice.
  const loadingFor = useRef<string | null>(null);

  const updateMessage = useCallback((id: string, fn: (m: UiMessage) => UiMessage) => {
    setMessages((list) => list.map((m) => (m.id === id ? fn(m) : m)));
  }, []);

  /** End a running answer right away (the server cancels its run when the connection closes). */
  const abort = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    setStreaming(false);
    setActivity(null);
  }, []);

  const newChat = useCallback(() => {
    abort();
    loadingFor.current = null;
    setThreadId(null);
    setMessages([]);
    setLoadError(null);
    setLoading(false);
  }, [abort]);

  const openChat = useCallback(
    async (id: string) => {
      if (id === threadId && !loadError) return;
      abort();
      loadingFor.current = id;
      setThreadId(id);
      setMessages([]);
      setLoadError(null);
      setLoading(true);
      try {
        const chat = await opts.current.client.getChat(id);
        if (loadingFor.current === id) setMessages(fromHistory(chat.messages ?? [], opts.current.history));
        // A question the agent is still waiting on (e.g. a Deep checkpoint) comes back as its card.
        void opts.current.client
          .getPendingInterrupt(id)
          .then((event) => {
            if (event && loadingFor.current === id) setMessages((list) => withPendingQuestion(list, event));
          })
          .catch(() => undefined);
      } catch (e) {
        if (loadingFor.current === id) setLoadError(`Could not load this chat: ${describeError(e)}`);
      } finally {
        if (loadingFor.current === id) setLoading(false);
      }
    },
    [threadId, loadError, abort],
  );

  const handleEvent = (assistantId: string, ev: StreamEvent) => {
    switch (ev.type) {
      case "thread":
        // We chose the id up front; the server echoes it.
        break;
      case "token":
        updateMessage(assistantId, (m) => ({ ...m, pending: m.pending + ev.content }));
        break;
      case "message":
        // The complete message replaces the tokens streamed for it, so the answer is not shown twice.
        if (ev.content.type === "ai") {
          const text = typeof ev.content.content === "string" ? ev.content.content : "";
          updateMessage(assistantId, (m) => ({
            ...m,
            parts: text.trim() ? [...m.parts, text] : m.parts,
            pending: "",
            unchecked: m.unchecked || ev.content.response_metadata?.unchecked,
          }));
        }
        break;
      case "status": {
        if (ev.phase === "done") {
          setActivity(null);
          break;
        }
        if (ev.label) setActivity(ev.label);
        if (ev.phase === "tool_call") {
          const step: Step = {
            id: ev.tool_call_id ?? uid("s"),
            label: ev.label || prettyTool(ev.tool ?? "tool"),
            done: false,
            ...(ev.tool ? { tool: ev.tool } : {}),
          };
          updateMessage(assistantId, (m) =>
            m.steps.some((s) => s.id === step.id) ? m : { ...m, steps: [...m.steps, step] },
          );
        } else if (ev.phase === "tool" && ev.tool_call_id) {
          const callId = ev.tool_call_id;
          updateMessage(assistantId, (m) => ({
            ...m,
            steps: m.steps.map((s) => (s.id === callId ? { ...s, done: true, failed: ev.failed } : s)),
          }));
        }
        break;
      }
      case "error":
        updateMessage(assistantId, (m) => ({ ...m, error: m.error ? `${m.error}\n${ev.content}` : ev.content }));
        break;
      case "clarification_required":
        // The run pauses here; the card under the text so far asks the user, and `answer` resumes it.
        updateMessage(assistantId, (m) => {
          const flushed = m.pending.trim() ? { ...m, parts: [...m.parts, m.pending], pending: "" } : m;
          return { ...flushed, questions: [...(flushed.questions ?? []), askedQuestion(ev, flushed)] };
        });
        setActivity(null);
        break;
      case "other":
        break;
    }
  };

  /** Stream one request into an assistant message: the shared start, error and end handling. */
  const run = async (assistantId: string, work: (signal: AbortSignal) => Promise<void>) => {
    setStreaming(true);
    setLoadError(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      await work(ctrl.signal);
    } catch (err) {
      if (isAbortError(err) || ctrl.signal.aborted) {
        updateMessage(assistantId, (m) => ({ ...m, stopped: true }));
      } else {
        updateMessage(assistantId, (m) => ({ ...m, error: describeError(err) }));
        opts.current.onError?.(err);
      }
    } finally {
      // Keep any unconfirmed tokens as the answer. Nothing runs once the stream ends: a step still
      // open is the question the run paused on (or a stopped call).
      updateMessage(assistantId, (m) => ({
        ...m,
        parts: m.pending.trim() ? [...m.parts, m.pending] : m.parts,
        pending: "",
        streaming: false,
        steps: m.steps.map((step) => (step.done ? step : { ...step, done: true })),
      }));
      if (abortRef.current === ctrl) {
        abortRef.current = null;
        setStreaming(false);
        setActivity(null);
      }
      opts.current.onTurnEnd?.();
    }
  };

  const send = async (text: string, extras: SendOptions = {}) => {
    if (streaming) return;
    const { client } = opts.current;
    const userMsg: UiMessage = {
      id: uid("u"),
      role: "user",
      parts: [text],
      pending: "",
      steps: [],
      ...(extras.images?.length ? { images: extras.images } : {}),
    };
    const assistant: UiMessage = {
      id: uid("a"),
      role: "assistant",
      parts: [],
      pending: "",
      steps: [],
      streaming: true,
      ...(extras.meta ? { meta: extras.meta } : {}),
      ...(extras.turn?.level ? { level: extras.turn.level } : {}),
    };
    setMessages((list) => [...list, userMsg, assistant]);
    setActivity("Starting…");
    let tid = threadId;
    await run(assistant.id, async (signal) => {
      if (!tid) {
        tid = newThreadId();
        const chat = await client.createChat(tid, titleFrom(text));
        loadingFor.current = tid;
        setThreadId(tid);
        opts.current.onChatCreated?.(chat);
      }
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      if (extras.turn) {
        setActivity("Setting search scope…");
        await client.setTurn(tid, extras.turn);
      }
      setActivity("Thinking…");
      await client.streamChat(
        { message: text, thread_id: tid, ...(extras.model ? { model: extras.model, provider: extras.provider } : {}) },
        (ev) => handleEvent(assistant.id, ev),
        signal,
      );
    });
    // Without a name the lists still work, so a failure here is not worth a message.
    if (tid) void client.nameChat(tid).then(({ named }) => named && opts.current.onChatNamed?.()).catch(() => undefined);
  };

  /**
   * Answer the question the assistant is waiting on; its run continues in the same answer.
   * `extras.turn` restates the message's options (level, scope) in case the server restarted.
   */
  const answer = async (text: string, extras: SendOptions = {}) => {
    const asking = pendingQuestion(messages);
    const tid = threadId;
    const question = asking && openQuestion(asking);
    if (streaming || !question || !tid || !text.trim()) return;
    const { interruptId } = question;
    updateMessage(asking.id, (m) => ({
      ...answerQuestion(m, interruptId, text.trim()),
      streaming: true,
      stopped: false,
      error: undefined,
    }));
    setActivity("Continuing…");
    await run(asking.id, async (signal) => {
      const { client } = opts.current;
      if (extras.turn) await client.setTurn(tid, extras.turn);
      await client.resumeChat(
        {
          thread_id: tid,
          interrupt_id: interruptId,
          kind: "clarification",
          answer: text.trim(),
          ...(extras.model ? { model: extras.model, provider: extras.provider } : {}),
        },
        (ev) => handleEvent(asking.id, ev),
        signal,
      );
    });
    // A reply that failed (or was stopped) before the run took it leaves the same question pending:
    // its card takes an answer again.
    const still = await opts.current.client.getPendingInterrupt(tid).catch(() => null);
    if (still?.interrupt_id === interruptId) {
      updateMessage(asking.id, (m) => answerQuestion(m, interruptId, undefined));
    }
  };

  const stop = useCallback(() => abortRef.current?.abort(), []);

  /** Delete the open chat on the server and start a new one. */
  const remove = async () => {
    const id = threadId;
    if (!id) return;
    await opts.current.client.deleteChat(id);
    newChat();
  };

  // Abort a running answer when the chat goes away.
  useEffect(() => () => abortRef.current?.abort(), []);

  /** The answer whose question the user has not answered yet (the composer then answers it). */
  const asking = pendingQuestion(messages);

  return {
    threadId,
    messages,
    loading,
    loadError,
    streaming,
    activity,
    asking,
    send,
    answer,
    stop,
    abort,
    newChat,
    openChat,
    remove,
  };
}

export type ChatController = ReturnType<typeof useChat>;
