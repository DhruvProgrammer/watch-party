import { useState } from "react";
import type { JoinAck } from "../../../shared/protocol.ts";
import { parseRoomInput } from "../lib/format.ts";
import { createSocket } from "../lib/socket.ts";
import { getClientId, getName, setName } from "../lib/storage.ts";
import { Icon } from "./Icon.tsx";

interface HomePageProps {
  navigate: (path: string) => void;
}

export function HomePage({ navigate }: HomePageProps) {
  const [name, setNameState] = useState(() => getName());
  const [joinInput, setJoinInput] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const requireName = (): string | null => {
    const clean = name.trim().slice(0, 24);
    if (!clean) {
      setError("Pick a display name first.");
      return null;
    }
    setName(clean);
    setNameState(clean);
    return clean;
  };

  const create = async (): Promise<void> => {
    const valid = requireName();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    const socket = createSocket();
    const ack = await new Promise<JoinAck>((resolve) => {
      const timer = window.setTimeout(
        () => resolve({ ok: false, error: "The server did not answer. Is it running?" }),
        8000,
      );
      socket.on("connect_error", () => {
        window.clearTimeout(timer);
        resolve({ ok: false, error: "Cannot reach the server." });
      });
      socket.on("connect", () => {
        socket.emit("room:create", { name: valid, clientId: getClientId() }, (result) => {
          window.clearTimeout(timer);
          resolve(result);
        });
      });
      socket.connect();
    });
    socket.disconnect();
    setBusy(false);
    if (!ack.ok || !ack.roomId) {
      setError(ack.error ?? "Could not create a room.");
      return;
    }
    navigate(`/r/${ack.roomId}`);
  };

  const join = (): void => {
    const valid = requireName();
    if (!valid) return;
    const roomId = parseRoomInput(joinInput);
    if (!roomId) {
      setError("That room code or invite link is not valid.");
      return;
    }
    setError(null);
    navigate(`/r/${roomId}`);
  };

  return (
    <div className="home">
      <header className="home-header container">
        <a className="brand" href="/" aria-label="Watch Party home">
          <span className="brand-mark" aria-hidden="true">
            <Icon name="play" size={18} />
          </span>
          <span className="brand-name">Watch Party</span>
        </a>
        <span className="home-header-note">No account. Just a link.</span>
      </header>

      <main className="home-main container">
        <section className="home-hero">
          <p className="eyebrow">Watch together, actually together</p>
          <h1 className="home-title">
            Same movie.
            <br />
            Same second.
          </h1>
          <p className="home-lede">
            Paste a video link, send the room to your friends, and press play once. If someone's
            connection hiccups the room waits, then everyone starts again on the same frame.
          </p>

          <div className="home-card card">
            <label className="field">
              <span className="field-label">Your name</span>
              <input
                className="input"
                value={name}
                maxLength={24}
                placeholder="e.g. Riya"
                autoComplete="nickname"
                onChange={(event) => setNameState(event.target.value)}
              />
            </label>

            <div className="home-actions">
              <button className="btn btn-primary" type="button" onClick={() => void create()} disabled={busy}>
                {busy ? "Creating…" : "Create a room"}
              </button>
              <span className="home-actions-or">or join one</span>
              <form
                className="join-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  join();
                }}
              >
                <label className="field field-inline">
                  <span className="field-label sr-only">Room code or invite link</span>
                  <input
                    className="input"
                    value={joinInput}
                    placeholder="Room code or invite link"
                    onChange={(event) => setJoinInput(event.target.value)}
                  />
                </label>
                <button className="btn btn-secondary" type="submit">
                  Join
                </button>
              </form>
            </div>

            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
          </div>

          <ul className="home-features">
            <li>
              <Icon name="users" />
              <div>
                <strong>Everyone controls</strong>
                <span>Anyone can play, pause or seek. You always see who did it.</span>
              </div>
            </li>
            <li>
              <Icon name="warning" />
              <div>
                <strong>Buffering pauses the room</strong>
                <span>One slow connection stops the movie for everyone, then resumes in sync.</span>
              </div>
            </li>
            <li>
              <Icon name="mic" />
              <div>
                <strong>Talk while you watch</strong>
                <span>Mic and camera over WebRTC, with chat alongside.</span>
              </div>
            </li>
            <li>
              <Icon name="headphones" />
              <div>
                <strong>Works on phone and laptop</strong>
                <span>Responsive layout, big touch targets, headphones recommended.</span>
              </div>
            </li>
          </ul>
        </section>
      </main>

      <footer className="home-footer container">
        <span>Your video is streamed from its own host. Nothing is uploaded here.</span>
      </footer>
    </div>
  );
}
