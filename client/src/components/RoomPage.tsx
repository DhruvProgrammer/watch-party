import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { useMedia } from "../hooks/useMedia.ts";
import { usePeerMesh } from "../hooks/usePeerMesh.ts";
import { useRoom, type ConnectionStatus } from "../hooks/useRoom.ts";
import { useSubtitles } from "../hooks/useSubtitles.ts";
import { useWakeLock } from "../hooks/useWakeLock.ts";
import { roomLink } from "../lib/format.ts";
import { getName, getAudioDelay, setAudioDelay, setName as persistName } from "../lib/storage.ts";
import { Banners } from "./Banners.tsx";
import { ChatPanel } from "./ChatPanel.tsx";
import { Icon } from "./Icon.tsx";
import { LoadBar } from "./LoadBar.tsx";
import { Player } from "./Player.tsx";
import { RemoteAudio } from "./RemoteAudio.tsx";
import { SettingsSheet } from "./SettingsSheet.tsx";
import { Toasts } from "./Toasts.tsx";
import { VideoTiles } from "./VideoTiles.tsx";

interface RoomPageProps {
  roomId: string;
  navigate: (path: string) => void;
}

function connectionLabel(status: ConnectionStatus): string {
  switch (status) {
    case "online":
      return "Live";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    default:
      return "Offline";
  }
}

export function RoomPage({ roomId, navigate }: RoomPageProps) {
  const [name, setName] = useState(() => getName());
  const [draft, setDraft] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [mobileTab, setMobileTab] = useState<"chat" | "people">("chat");
  const [copied, setCopied] = useState(false);
  const [echoHint, setEchoHint] = useState(true);
  const [audioDelay, setAudioDelayState] = useState(() => getAudioDelay());

  const {
    room,
    members,
    chat,
    notices,
    connection,
    joinError,
    selfId,
    clock,
    control,
    setVideo,
    reportBufferStart,
    reportBufferReady,
    reportBarrierReady,
    reportVideoLoaded,
    skipBuffer,
    sendChat,
    setMediaState,
    sendSignal,
    selectAudioLanguage,
    requestSubtitle,
    requestAudio,
    subtitleReady,
    audioReady,
    extraction,
    extractionError,
    onSignal,
    leave,
    dismissNotice,
  } = useRoom(roomId, name, Boolean(name));

  const media = useMedia();
  const subtitles = useSubtitles();
  const { remoteStreams, peerStates } = usePeerMesh({
    selfId,
    memberIds: members.map((member) => member.id),
    localStream: media.stream,
    cameraEnabled: media.camOn && !media.audioOnly,
    sendSignal,
    onSignal,
  });

  useWakeLock(Boolean(room?.videoUrl));

  useEffect(() => {
    if (connection === "online") setMediaState(media.micOn, media.camOn);
  }, [media.micOn, media.camOn, connection, setMediaState]);

  // Alternate audio: when the room picks a non-default track, extract it once
  // and hand it to the player, which mutes the video and syncs the audio file.
  const requestedAudioRef = useRef<Set<string>>(new Set());
  const audioTracks = room?.embeddedAudio ?? [];
  const selectedLanguage = room?.audioLanguage?.toLowerCase() ?? null;
  const selectedAudioIndex = selectedLanguage
    ? (audioTracks.find((track) => track.language?.toLowerCase() === selectedLanguage)?.index ?? null)
    : null;
  const defaultAudioIndex = audioTracks[0]?.index ?? null;
  const alternateIndex =
    selectedAudioIndex !== null && selectedAudioIndex !== defaultAudioIndex ? selectedAudioIndex : null;
  const alternateReady = alternateIndex !== null ? audioReady[alternateIndex] : undefined;

  useEffect(() => {
    if (alternateIndex === null || alternateReady?.url) return;
    const key = `${room?.videoUrl ?? ""}:${alternateIndex}`;
    if (requestedAudioRef.current.has(key)) return;
    requestedAudioRef.current.add(key);
    void requestAudio(alternateIndex);
  }, [alternateIndex, alternateReady, requestAudio, room?.videoUrl]);

  const alternateAudio =
    alternateIndex !== null && alternateReady?.url
      ? {
          url: alternateReady.url,
          label: audioTracks.find((track) => track.index === alternateIndex)?.title ?? "Alternate audio",
          startOffset: audioTracks.find((track) => track.index === alternateIndex)?.startOffset ?? 0,
        }
      : null;
  const preparingAudio =
    alternateIndex !== null && !alternateReady?.url && !alternateReady?.error;

  const changeAudioDelay = (value: number): void => {
    const clamped = Math.max(-5, Math.min(5, Math.round(value * 10) / 10));
    setAudioDelayState(clamped);
    setAudioDelay(clamped);
  };

  const copyInvite = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(roomLink(roomId));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy this invite link", roomLink(roomId));
    }
  };

  const shareInvite = async (): Promise<void> => {
    if (navigator.share) {
      try {
        await navigator.share({ title: "Watch Party", text: "Join my watch party", url: roomLink(roomId) });
        return;
      } catch {
        // user cancelled: fall through to copy
      }
    }
    await copyInvite();
  };

  const handleLeave = (): void => {
    leave();
    navigate("/");
  };

  const switchTab = (next: "chat" | "people"): void => {
    setMobileTab(next);
    window.requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus());
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    switchTab(mobileTab === "people" ? "chat" : "people");
  };

  if (!name) {
    return (
      <div className="gate">
        <form
          className="card gate-card"
          onSubmit={(event) => {
            event.preventDefault();
            const clean = draft.trim().slice(0, 24);
            if (!clean) return;
            persistName(clean);
            setName(clean);
          }}
        >
          <span className="brand-mark" aria-hidden="true">
            <Icon name="play" size={18} />
          </span>
          <h1>Join the party</h1>
          <p className="muted">Pick a name so people know who paused the movie.</p>
          <label className="field">
            <span className="field-label">Display name</span>
            <input
              className="input"
              value={draft}
              maxLength={24}
              autoFocus
              placeholder="e.g. Amit"
              onChange={(event) => setDraft(event.target.value)}
            />
          </label>
          <button className="btn btn-primary btn-block" type="submit" disabled={!draft.trim()}>
            Enter room
          </button>
        </form>
      </div>
    );
  }

  if (joinError) {
    return (
      <div className="gate">
        <div className="card gate-card">
          <span className="gate-icon" aria-hidden="true">
            <Icon name="warning" size={26} />
          </span>
          <h1>Can't join this room</h1>
          <p className="muted">{joinError}</p>
          <button className="btn btn-primary btn-block" type="button" onClick={() => navigate("/")}>
            Back home
          </button>
        </div>
      </div>
    );
  }

  if (!room) {
    return (
      <div className="room room-loading">
        <div className="container room-loading-inner" aria-busy="true" aria-label="Joining room">
          <div className="skeleton skeleton-title" />
          <div className="skeleton skeleton-player" />
          <div className="skeleton skeleton-line" />
          <div className="skeleton skeleton-line short" />
          <p className="muted">{connectionLabel(connection)}</p>
        </div>
      </div>
    );
  }

  const hasVideo = Boolean(room.videoUrl);
  const failedPeers = members.filter((member) => peerStates[member.id] === "failed");

  return (
    <div className="room">
      <header className="room-header container">
        <div className="room-header-left">
          <button className="brand brand-sm" type="button" onClick={() => navigate("/")} aria-label="Watch Party home">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="play" size={16} />
            </span>
            <span className="brand-name">Watch Party</span>
          </button>
          <span className="room-code" title="Room code">
            {roomId}
          </span>
        </div>
        <div className="room-header-right">
          <span className={`connection connection-${connection}`} role="status">
            <span className="connection-dot" aria-hidden="true" />
            <span className="connection-label">{connectionLabel(connection)}</span>
          </span>
          <button className="btn btn-secondary btn-small" type="button" onClick={() => void shareInvite()}>
            <Icon name="link" size={16} /> {copied ? "Copied!" : "Invite"}
          </button>
        </div>
      </header>

      <main className="room-grid">
        <section className="stage" aria-label="Video and call">
          {hasVideo ? (
            <Player
              room={room}
              serverNow={() => clock.serverNow()}
              control={control}
              reportBufferStart={reportBufferStart}
              reportBufferReady={reportBufferReady}
              reportBarrierReady={reportBarrierReady}
              reportVideoLoaded={reportVideoLoaded}
              micOn={media.micOn}
              camOn={media.camOn}
              onToggleMic={() => void media.toggleMic()}
              onToggleCam={() => void media.toggleCam()}
              active={connection === "online"}
              subtitles={subtitles}
              embeddedSubtitles={room.embeddedSubtitles}
              subtitleReady={subtitleReady}
              onRequestSubtitle={requestSubtitle}
              selectAudioLanguage={selectAudioLanguage}
              preparingAudio={preparingAudio}
              alternateAudio={alternateAudio}
              audioDelay={audioDelay}
              extraction={extraction}
              extractionError={extractionError}
              onRetryAudio={() => {
                if (alternateIndex !== null) void requestAudio(alternateIndex);
              }}
            />
          ) : (
            <div className="stage-empty">
              <h2>Paste something to watch</h2>
              <p className="muted">
                A direct link to an MP4, WebM or HLS playlist. Everyone loads it from the same host.
              </p>
              <LoadBar hasVideo={false} onLoad={setVideo} />
            </div>
          )}

          <Banners room={room} serverNow={() => clock.serverNow()} skipBuffer={skipBuffer} />

          {connection === "offline" ? (
            <div className="banner banner-error" role="alert">
              <Icon name="warning" size={16} />
              <span>Disconnected from the room.</span>
              <button className="btn btn-small btn-secondary" type="button" onClick={() => window.location.reload()}>
                Rejoin
              </button>
            </div>
          ) : null}

          {failedPeers.length > 0 ? (
            <div className="banner banner-error" role="alert">
              <Icon name="warning" size={16} />
              <span>
                Couldn't connect mic/camera to {failedPeers.map((member) => member.name).join(", ")}.
                This network needs a TURN relay.
              </span>
            </div>
          ) : null}

          {preparingAudio ? (
            <div className="banner banner-warn" role="status">
              <Icon name="headphones" size={16} />
              <span>
                Preparing the alternate audio… the server reads the whole video once, so this can
                take several minutes for a large file.
              </span>
            </div>
          ) : null}

          {alternateReady?.error ? (
            <div className="banner banner-error" role="alert">
              <Icon name="warning" size={16} />
              <span>Could not extract that audio track. Try another language or reload the video.</span>
            </div>
          ) : null}

          {hasVideo ? <LoadBar compact hasVideo onLoad={setVideo} /> : null}

          {media.error ? (
            <div className="banner banner-error" role="alert">
              <Icon name="warning" size={16} />
              <span>{media.error}</span>
              <button className="icon-btn icon-btn-small" type="button" onClick={media.clearError} aria-label="Dismiss">
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}

          {media.micOn && echoHint ? (
            <div className="banner banner-warn">
              <Icon name="headphones" size={16} />
              <span>Wear headphones so the movie doesn't echo through your mic.</span>
              <button className="icon-btn icon-btn-small" type="button" onClick={() => setEchoHint(false)} aria-label="Dismiss">
                <Icon name="close" size={14} />
              </button>
            </div>
          ) : null}

          <div className="stage-actions">
            <button
              className={`btn btn-toggle${media.micOn ? " is-on" : ""}`}
              type="button"
              aria-pressed={media.micOn}
              onClick={() => void media.toggleMic()}
            >
              <Icon name={media.micOn ? "mic" : "mic-off"} />
              <span>{media.micOn ? "Mic on" : "Mic off"}</span>
            </button>
            <button
              className={`btn btn-toggle${media.camOn ? " is-on" : ""}`}
              type="button"
              aria-pressed={media.camOn}
              onClick={() => void media.toggleCam()}
            >
              <Icon name={media.camOn ? "camera" : "camera-off"} />
              <span>{media.camOn ? "Camera on" : "Camera off"}</span>
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => void shareInvite()}>
              <Icon name="link" />
              <span>Invite</span>
            </button>
            <button className="btn btn-ghost" type="button" onClick={() => setSettingsOpen(true)}>
              <Icon name="settings" />
              <span>Settings</span>
            </button>
          </div>

          <div className="mobile-tabs" role="tablist" aria-label="Room panels">
            <button
              id="tab-people"
              type="button"
              role="tab"
              aria-selected={mobileTab === "people"}
              aria-controls="panel-people"
              tabIndex={mobileTab === "people" ? 0 : -1}
              className={`mobile-tab${mobileTab === "people" ? " is-active" : ""}`}
              onClick={() => setMobileTab("people")}
              onKeyDown={onTabKeyDown}
            >
              <Icon name="users" size={16} /> People ({members.length})
            </button>
            <button
              id="tab-chat"
              type="button"
              role="tab"
              aria-selected={mobileTab === "chat"}
              aria-controls="panel-chat"
              tabIndex={mobileTab === "chat" ? 0 : -1}
              className={`mobile-tab${mobileTab === "chat" ? " is-active" : ""}`}
              onClick={() => setMobileTab("chat")}
              onKeyDown={onTabKeyDown}
            >
              <Icon name="chat" size={16} /> Chat
            </button>
          </div>
        </section>

        <aside className="side">
          <section
            id="panel-people"
            role="tabpanel"
            aria-labelledby="tab-people"
            className={`panel people side-panel${mobileTab === "people" ? " is-active" : ""}`}
            aria-label="Participants"
          >
            <header className="panel-header">
              <h2>People</h2>
              <span className="panel-meta">{members.length}</span>
            </header>
            <VideoTiles
              members={members}
              selfId={selfId}
              localStream={media.stream}
              remoteStreams={remoteStreams}
              localMicOn={media.micOn}
              localCamOn={media.camOn}
              bufferingIds={room.buffering.map((member) => member.id)}
              peerStates={peerStates}
            />
          </section>

          <div
            id="panel-chat"
            role="tabpanel"
            aria-labelledby="tab-chat"
            className={`chat-wrap side-panel${mobileTab === "chat" ? " is-active" : ""}`}
          >
            <ChatPanel chat={chat} selfId={selfId} sendChat={sendChat} />
          </div>
        </aside>
      </main>

      <Toasts notices={notices} dismiss={dismissNotice} />
      <RemoteAudio streams={remoteStreams} />
      <SettingsSheet
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        media={media}
        subtitles={subtitles}
        embeddedSubtitles={room.embeddedSubtitles}
        subtitleReady={subtitleReady}
        onRequestSubtitle={requestSubtitle}
        embeddedAudio={room.embeddedAudio}
        audioReady={audioReady}
        audioLanguage={room.audioLanguage}
        onSelectAudio={selectAudioLanguage}
        audioDelay={audioDelay}
        onAudioDelayChange={changeAudioDelay}
        inviteLink={roomLink(roomId)}
        copied={copied}
        onCopyInvite={() => void copyInvite()}
        onLeave={handleLeave}
      />
    </div>
  );
}
