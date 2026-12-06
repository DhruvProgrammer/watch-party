import { useEffect, useRef, useState } from "react";
import type { EmbeddedAudio, EmbeddedSubtitle } from "../../../shared/protocol.ts";
import { mediaTrackLabel, parseOffsetInput } from "../../../shared/text.ts";
import type { MediaController } from "../hooks/useMedia.ts";
import type { SubtitleController } from "../hooks/useSubtitles.ts";
import { Icon } from "./Icon.tsx";

interface SettingsSheetProps {
  open: boolean;
  onClose: () => void;
  media: MediaController;
  subtitles: SubtitleController;
  embeddedSubtitles: EmbeddedSubtitle[];
  subtitleReady: Record<number, { url?: string; error?: string }>;
  onRequestSubtitle: (
    trackIndex: number,
  ) => Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }>;
  embeddedAudio: EmbeddedAudio[];
  audioReady: Record<number, { url?: string; error?: string }>;
  audioLanguage: string | null;
  onSelectAudio: (language: string) => void;
  audioDelay: number;
  onAudioDelayChange: (value: number) => void;
  inviteLink: string;
  copied: boolean;
  onCopyInvite: () => void;
  onLeave: () => void;
}

const SHORTCUTS: Array<[string, string]> = [
  ["Space / K", "Play or pause for everyone"],
  ["← / →", "Seek back or forward 10 seconds"],
  ["M", "Mute the movie locally"],
  ["F", "Fullscreen (or full-viewport on iPhone)"],
  ["Esc", "Leave fullscreen"],
];

export function SettingsSheet({
  open,
  onClose,
  media,
  subtitles,
  embeddedSubtitles,
  subtitleReady,
  onRequestSubtitle,
  embeddedAudio,
  audioReady,
  audioLanguage,
  onSelectAudio,
  audioDelay,
  onAudioDelayChange,
  inviteLink,
  copied,
  onCopyInvite,
  onLeave,
}: SettingsSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [pending, setPending] = useState<number[]>([]);
  const [offsetDraft, setOffsetDraft] = useState("");

  useEffect(() => {
    if (!open) return;
    setPending((previous) => previous.filter((index) => !subtitleReady[index]));
  }, [subtitleReady, open]);

  const requestTrack = async (track: EmbeddedSubtitle): Promise<void> => {
    setPending((previous) => [...previous, track.index]);
    const result = await onRequestSubtitle(track.index);
    if (result.url) {
      subtitles.loadUrl(track.title || track.language || `Track ${track.index + 1}`, result.url);
      setPending((previous) => previous.filter((index) => index !== track.index));
    } else if (!result.ok) {
      setPending((previous) => previous.filter((index) => index !== track.index));
    }
  };

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    else if (!open && dialog.open) dialog.close();
  }, [open]);

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="sheet-dialog"
      aria-labelledby="settings-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="sheet">
        <header className="sheet-header">
          <h2 id="settings-title">Room settings</h2>
          <button className="icon-btn" type="button" onClick={onClose} aria-label="Close settings">
            <Icon name="close" />
          </button>
        </header>

        <div className="sheet-body">
          <section className="sheet-section">
            <h3>Invite</h3>
            <div className="copy-row">
              <input
                className="input"
                value={inviteLink}
                readOnly
                aria-label="Invite link"
                onFocus={(event) => event.currentTarget.select()}
              />
              <button className="btn btn-secondary" type="button" onClick={onCopyInvite}>
                <Icon name="copy" size={16} /> {copied ? "Copied" : "Copy"}
              </button>
            </div>
          </section>

          <section className="sheet-section">
            <h3>Devices</h3>
            <label className="field">
              <span className="field-label">Microphone</span>
              <select
                className="input"
                value={media.micId ?? ""}
                onChange={(event) => void media.selectMic(event.target.value)}
                disabled={media.devices.mics.length === 0}
              >
                <option value="">{media.devices.mics.length ? "Default microphone" : "No microphone found"}</option>
                {media.devices.mics.map((device, index) => (
                  <option value={device.deviceId} key={device.deviceId}>
                    {device.label || `Microphone ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">Camera</span>
              <select
                className="input"
                value={media.camId ?? ""}
                onChange={(event) => void media.selectCam(event.target.value)}
                disabled={media.devices.cams.length === 0}
              >
                <option value="">{media.devices.cams.length ? "Default camera" : "No camera found"}</option>
                {media.devices.cams.map((device, index) => (
                  <option value={device.deviceId} key={device.deviceId}>
                    {device.label || `Camera ${index + 1}`}
                  </option>
                ))}
              </select>
            </label>
          </section>

          <section className="sheet-section">
            <h3>Subtitles</h3>
            <label className="field">
              <span className="field-label">Subtitle file (.vtt or .srt)</span>
              <input
                className="input"
                type="file"
                accept=".vtt,.srt,text/vtt,application/x-subrip"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void subtitles.loadFile(file);
                  event.target.value = "";
                }}
              />
            </label>
            {embeddedSubtitles.length > 0 ? (
              <div className="subtitle-list">
                <span className="field-label">Embedded tracks</span>
                {embeddedSubtitles.map((track) => {
                  const ready = subtitleReady[track.index];
                  const isPending = pending.includes(track.index);
                  const label = mediaTrackLabel(track, "subtitle");
                  return (
                    <div className="subtitle-row" key={track.index}>
                      <span className="subtitle-name">{label}</span>
                      {ready?.url ? (
                        <button
                          className="btn btn-secondary btn-small"
                          type="button"
                          onClick={() => void subtitles.loadUrl(label, ready.url!)}
                        >
                          Show
                        </button>
                      ) : (
                        <button
                          className="btn btn-ghost btn-small"
                          type="button"
                          disabled={isPending}
                          onClick={() => void requestTrack(track)}
                        >
                          {isPending ? "Extracting…" : ready?.error ? "Retry" : "Extract"}
                        </button>
                      )}
                    </div>
                  );
                })}
                <p className="sheet-note">
                  Extracted from the video on the server. Each person chooses their own; it is not
                  synced.
                </p>
              </div>
            ) : null}
            {subtitles.track ? (
              <>
                <label className="switch-row">
                  <input
                    type="checkbox"
                    checked={subtitles.enabled}
                    onChange={(event) => subtitles.setEnabled(event.target.checked)}
                  />
                  <span>
                    <strong>{subtitles.track.name}</strong>
                    <span className="muted">Only you see these. Subtitles are never synced.</span>
                  </span>
                </label>
                <div className="delay-row">
                  <span className="field-label">Subtitle offset</span>
                  <button className="btn btn-secondary btn-small" type="button" onClick={() => subtitles.nudge(-0.1)}>
                    −0.1s
                  </button>
                  <span className="delay-value" aria-live="polite">
                    {subtitles.offset > 0 ? "+" : ""}
                    {subtitles.offset.toFixed(1)}s
                  </span>
                  <button className="btn btn-secondary btn-small" type="button" onClick={() => subtitles.nudge(0.1)}>
                    +0.1s
                  </button>
                </div>
                <form
                  className="delay-row"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const parsed = parseOffsetInput(offsetDraft);
                    if (parsed === null) return;
                    subtitles.setOffset(parsed);
                    setOffsetDraft("");
                  }}
                >
                  <label className="sr-only" htmlFor="subtitle-offset">
                    Subtitle offset in seconds or minutes:seconds
                  </label>
                  <input
                    id="subtitle-offset"
                    className="input"
                    placeholder="-45.5 or 1:30"
                    value={offsetDraft}
                    onChange={(event) => setOffsetDraft(event.target.value)}
                  />
                  <button
                    className="btn btn-secondary btn-small"
                    type="submit"
                    disabled={parseOffsetInput(offsetDraft) === null}
                  >
                    Apply
                  </button>
                </form>
                <p className="sheet-note">Only you see this offset. Positive values show subtitles later.</p>
                <button className="btn btn-ghost btn-small" type="button" onClick={subtitles.clear}>
                  Remove subtitles
                </button>
              </>
            ) : (
              <p className="sheet-note">
                Everyone can load their own subtitle file. It is not synced to the room.
              </p>
            )}
            {subtitles.error ? (
              <p className="form-error" role="alert">
                {subtitles.error}
              </p>
            ) : null}
          </section>

          {embeddedAudio.length > 0 ? (
            <section className="sheet-section">
              <h3>Audio language</h3>
              <div className="subtitle-list">
                {embeddedAudio.map((track) => {
                  const label = mediaTrackLabel(track, "audio");
                  const selected = Boolean(
                    track.language &&
                      audioLanguage &&
                      track.language.toLowerCase() === audioLanguage.toLowerCase(),
                  );
                  return (
                    <div className="subtitle-row" key={track.index}>
                      <span className="subtitle-name">
                        {label}
                        {selected ? " · selected" : ""}
                      </span>
                      {track.language ? (
                        <button
                          className="btn btn-secondary btn-small"
                          type="button"
                          onClick={() => onSelectAudio(track.language)}
                          disabled={selected}
                        >
                          {selected ? "Playing" : "Set for everyone"}
                        </button>
                      ) : (
                        <span className="muted">no language tag</span>
                      )}
                    </div>
                  );
                })}
              </div>
              <p className="sheet-note">
                Everyone hears the same language. The alternate track is extracted on the server
                the first time; that can take a while.
              </p>
              {embeddedAudio.some((track) => audioReady[track.index]?.error) ? (
                <p className="form-error" role="alert">
                  One audio track could not be extracted.
                </p>
              ) : null}
            </section>
          ) : null}

          <section className="sheet-section">
            <h3>Call</h3>
            <label className="switch-row">
              <input
                type="checkbox"
                checked={media.audioOnly}
                onChange={(event) => media.setAudioOnly(event.target.checked)}
              />
              <span>
                <strong>Audio only</strong>
                <span className="muted">Save bandwidth on weak mobile data. Camera turns off.</span>
              </span>
            </label>
            <p className="sheet-note">
              <Icon name="headphones" size={16} /> Headphones prevent the movie's sound from echoing
              back through your mic.
            </p>
          </section>

          <section className="sheet-section">
            <h3>Playback</h3>
            <div className="delay-row">
              <span className="field-label">Audio delay</span>
              <button
                className="btn btn-secondary btn-small"
                type="button"
                onClick={() => onAudioDelayChange(audioDelay - 0.1)}
              >
                −0.1s
              </button>
              <span className="delay-value" aria-live="polite">
                {audioDelay > 0 ? "+" : ""}
                {audioDelay.toFixed(1)}s
              </span>
              <button
                className="btn btn-secondary btn-small"
                type="button"
                onClick={() => onAudioDelayChange(audioDelay + 0.1)}
              >
                +0.1s
              </button>
              {audioDelay !== 0 ? (
                <button className="btn btn-ghost btn-small" type="button" onClick={() => onAudioDelayChange(0)}>
                  Reset
                </button>
              ) : null}
            </div>
            <p className="sheet-note">
              Only affects this device. Positive values play the alternate audio later.
            </p>
          </section>

          <section className="sheet-section">
            <h3>Keyboard shortcuts</h3>
            <div className="table-scroll">
              <table className="data-table">
                <colgroup>
                  <col style={{ width: "30%" }} />
                  <col style={{ width: "70%" }} />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Keys</th>
                    <th scope="col">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {SHORTCUTS.map(([keys, action]) => (
                    <tr key={keys}>
                      <td>
                        <kbd>{keys}</kbd>
                      </td>
                      <td>{action}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <section className="sheet-section">
            <h3>Privacy</h3>
            <p className="sheet-note">
              Camera and mic media go directly between browsers. Nothing is recorded or stored by
              this app. Video links live in memory and disappear with the room.
            </p>
          </section>

          <button className="btn btn-danger btn-block" type="button" onClick={onLeave}>
            Leave room
          </button>
        </div>
      </section>
    </dialog>
  );
}
