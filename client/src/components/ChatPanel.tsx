import { useEffect, useRef, useState } from "react";
import type { ChatMessage } from "../../../shared/protocol.ts";
import { Icon } from "./Icon.tsx";

interface ChatPanelProps {
  chat: ChatMessage[];
  selfId: string;
  sendChat: (text: string) => Promise<{ ok: boolean; error?: string }>;
}

export function ChatPanel({ chat, selfId, sendChat }: ChatPanelProps) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  useEffect(() => {
    const list = listRef.current;
    if (list && stickToBottomRef.current) list.scrollTop = list.scrollHeight;
  }, [chat.length]);

  const submit = async (): Promise<void> => {
    const value = text.trim();
    if (!value) return;
    setText("");
    const result = await sendChat(value);
    if (!result.ok) {
      setError(result.error ?? "Message was not sent.");
      setText(value);
    } else {
      setError(null);
    }
  };

  return (
    <section className="panel chat" aria-label="Chat">
      <header className="panel-header">
        <h2>Chat</h2>
        <span className="panel-meta">{chat.length > 0 ? `${chat.length}` : ""}</span>
      </header>
      <div
        className="chat-list"
        ref={listRef}
        aria-live="polite"
        onScroll={(event) => {
          const list = event.currentTarget;
          stickToBottomRef.current = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
        }}
      >
        {chat.length === 0 ? <p className="empty">No messages yet. Say hi.</p> : null}
        {chat.map((message) => (
          <div className={`chat-message${message.authorId === selfId ? " is-self" : ""}`} key={message.id}>
            <span className="chat-author" style={{ color: message.color }}>
              {message.authorName}
              {message.authorId === selfId ? " (you)" : ""}
            </span>
            <p className="chat-text">{message.text}</p>
          </div>
        ))}
      </div>
      {error ? <p className="chat-error" role="alert">{error}</p> : null}
      <form
        className="chat-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="sr-only" htmlFor="chat-input">
          Message
        </label>
        <input
          id="chat-input"
          className="input"
          value={text}
          maxLength={500}
          placeholder="Message the room"
          autoComplete="off"
          onChange={(event) => setText(event.target.value)}
        />
        <button className="icon-btn" type="submit" aria-label="Send message" disabled={!text.trim()}>
          <Icon name="send" />
        </button>
      </form>
    </section>
  );
}
