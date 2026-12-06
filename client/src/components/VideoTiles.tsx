import { useEffect, useRef } from "react";
import type { MemberInfo } from "../../../shared/protocol.ts";
import { Icon } from "./Icon.tsx";

interface VideoTilesProps {
  members: MemberInfo[];
  selfId: string;
  localStream: MediaStream | null;
  remoteStreams: Record<string, MediaStream>;
  localMicOn: boolean;
  localCamOn: boolean;
  bufferingIds: string[];
  peerStates?: Record<string, RTCPeerConnectionState>;
}

function StreamVideo({
  stream,
  muted,
  mirrored,
  label,
}: {
  stream: MediaStream;
  muted: boolean;
  mirrored: boolean;
  label: string;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    video.srcObject = stream;
    const play = (): void => {
      void video.play().catch(() => undefined);
    };
    // Tracks can be added after the element mounts (camera flag arrives before
    // the WebRTC track). Re-attaching the stream makes the element pick them up.
    const onTrackChange = (): void => {
      video.srcObject = null;
      video.srcObject = stream;
      play();
    };
    play();
    stream.addEventListener("addtrack", onTrackChange);
    stream.addEventListener("removetrack", onTrackChange);
    return () => {
      stream.removeEventListener("addtrack", onTrackChange);
      stream.removeEventListener("removetrack", onTrackChange);
      video.srcObject = null;
    };
  }, [stream]);
  return (
    <video
      ref={ref}
      className={`tile-video${mirrored ? " is-mirrored" : ""}`}
      autoPlay
      playsInline
      muted={muted}
      aria-label={label}
    />
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function VideoTiles({
  members,
  selfId,
  localStream,
  remoteStreams,
  localMicOn,
  localCamOn,
  bufferingIds,
  peerStates = {},
}: VideoTilesProps) {
  const ordered = [...members].sort((a, b) => (a.id === selfId ? -1 : b.id === selfId ? 1 : a.joinedAt - b.joinedAt));
  return (
    <div className="tiles" role="list" aria-label="Participants">
      {ordered.map((member) => {
        const isSelf = member.id === selfId;
        const stream = isSelf ? localStream : remoteStreams[member.id];
        const micOn = isSelf ? localMicOn : member.micOn;
        const camOn = isSelf ? localCamOn : member.camOn;
        const buffering = bufferingIds.includes(member.id);
        const peerState = isSelf ? undefined : peerStates[member.id];
        return (
          <div
            className={`tile${buffering ? " is-buffering" : ""}`}
            role="listitem"
            key={member.id}
            data-member-id={member.id}
            data-self={isSelf ? "true" : "false"}
            style={{ "--member-color": member.color } as React.CSSProperties}
          >
            {stream && camOn ? (
              <StreamVideo
                stream={stream}
                muted
                mirrored={isSelf}
                label={isSelf ? "Your camera" : `${member.name}'s camera`}
              />
            ) : (
              <div className="tile-avatar" aria-hidden="true">
                {initials(member.name)}
              </div>
            )}
            <div className="tile-footer">
              <span className="tile-name">
                {member.name}
                {isSelf ? " (you)" : ""}
                {member.isHost ? <span className="tile-host">host</span> : null}
              </span>
              <span className="tile-badges">
                {peerState === "failed" || peerState === "disconnected" ? (
                  <span className="badge badge-failed" title={`Media connection: ${peerState}`}>
                    <Icon name="warning" size={14} />
                    <span className="sr-only">Media connection {peerState}</span>
                  </span>
                ) : null}
                {buffering ? (
                  <span className="badge badge-buffering" title="Buffering">
                    <span className="spinner spinner-small" aria-hidden="true" />
                    <span className="sr-only">Buffering</span>
                  </span>
                ) : null}
                <span className={micOn ? "badge badge-on" : "badge badge-off"} title={micOn ? "Mic on" : "Mic off"}>
                  <Icon name={micOn ? "mic" : "mic-off"} size={14} />
                  <span className="sr-only">{micOn ? "Mic on" : "Mic off"}</span>
                </span>
                <span className={camOn ? "badge badge-on" : "badge badge-off"} title={camOn ? "Camera on" : "Camera off"}>
                  <Icon name={camOn ? "camera" : "camera-off"} size={14} />
                  <span className="sr-only">{camOn ? "Camera on" : "Camera off"}</span>
                </span>
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}
