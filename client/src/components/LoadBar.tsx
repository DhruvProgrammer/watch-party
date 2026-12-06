import { useState } from "react";
import type { ControlAck } from "../../../shared/protocol.ts";

interface LoadBarProps {
  hasVideo: boolean;
  onLoad: (url: string) => Promise<ControlAck>;
  compact?: boolean;
}

function pageLinkHint(value: string): string | null {
  if (!value.trim()) return null;
  let host: string;
  try {
    host = new URL(value.trim()).hostname;
  } catch {
    return null;
  }
  if (host.includes("drive.google.com")) return "Google Drive page links rarely play directly. Prefer a direct MP4 URL.";
  if (host.includes("dropbox.com")) return "Dropbox links need ?dl=1 (or raw=1) to serve the file directly.";
  if (host.includes("mega.nz")) return "MEGA page links are not direct video URLs.";
  if (host.includes("youtube.com") || host.includes("youtu.be")) return "YouTube links cannot be played here. Use a direct video file.";
  return null;
}

export function LoadBar({ hasVideo, onLoad, compact = false }: LoadBarProps) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (value: string): Promise<void> => {
    if (!value.trim() || busy) return;
    if (hasVideo && !confirming) {
      setConfirming(true);
      return;
    }
    setBusy(true);
    const result = await onLoad(value.trim());
    setBusy(false);
    setConfirming(false);
    if (!result.ok) {
      setError(result.error ?? "Could not load that link.");
      return;
    }
    setError(null);
    setUrl("");
  };

  const hint = pageLinkHint(url);

  return (
    <div className={`load-bar${compact ? " is-compact" : ""}`}>
      <form
        className="load-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submit(url);
        }}
      >
        <label className="sr-only" htmlFor={compact ? "video-url-compact" : "video-url"}>
          Direct video link
        </label>
        <input
          id={compact ? "video-url-compact" : "video-url"}
          className="input"
          value={url}
          placeholder={hasVideo ? "Replace with another video link" : "Paste a direct video link (MP4, WebM, HLS)"}
          inputMode="url"
          autoComplete="off"
          onChange={(event) => {
            setUrl(event.target.value);
            setConfirming(false);
          }}
        />
        {confirming ? (
          <div className="load-confirm">
            <span>Replace the current video?</span>
            <button className="btn btn-danger btn-small" type="button" onClick={() => void submit(url)}>
              Replace
            </button>
            <button className="btn btn-ghost btn-small" type="button" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        ) : (
          <button className="btn btn-primary" type="submit" disabled={busy || !url.trim()}>
            {busy ? "Loading…" : hasVideo ? "Replace" : "Load"}
          </button>
        )}
      </form>
      {hint ? <p className="load-hint">{hint}</p> : null}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
