import { useCallback, useEffect, useRef, useState } from "react";
import type { SignalKind, SignalMessage, TurnCredentials } from "../../../shared/protocol.ts";
import { PeerMesh } from "../rtc/PeerMesh.ts";

interface Options {
  selfId: string;
  memberIds: string[];
  localStream: MediaStream | null;
  cameraEnabled: boolean;
  sendSignal: (to: string, kind: SignalKind, payload: unknown) => void;
  onSignal: (handler: (message: SignalMessage) => void) => () => void;
}

/** Owns one PeerMesh for the room and exposes received media streams by member id. */
export function usePeerMesh(options: Options): {
  remoteStreams: Record<string, MediaStream>;
  peerStates: Record<string, RTCPeerConnectionState>;
} {
  const { selfId, memberIds, localStream, cameraEnabled, sendSignal, onSignal } = options;
  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [peerStates, setPeerStates] = useState<Record<string, RTCPeerConnectionState>>({});
  const [mesh, setMesh] = useState<PeerMesh | null>(null);
  const sendSignalRef = useRef(sendSignal);
  sendSignalRef.current = sendSignal;

  useEffect(() => {
    const instance = new PeerMesh({
      selfId,
      sendSignal: (to, kind, payload) => sendSignalRef.current(to, kind, payload),
      onRemoteStream: (peerId, stream) => {
        setRemoteStreams((previous) => {
          const next = { ...previous };
          if (stream && stream.getTracks().length > 0) next[peerId] = stream;
          else delete next[peerId];
          return next;
        });
      },
      onPeerState: (peerId, state) => {
        setPeerStates((previous) => ({ ...previous, [peerId]: state }));
      },
    });
    setMesh(instance);

    let cancelled = false;
    fetch("/api/turn")
      .then((response) => response.json() as Promise<TurnCredentials>)
      .then((data) => {
        if (!cancelled && Array.isArray(data.iceServers)) instance.setIceServers(data.iceServers);
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      instance.close();
      setMesh((current) => (current === instance ? null : current));
    };
  }, [selfId]);

  const memberKey = [...memberIds].sort().join(",");

  useEffect(() => {
    if (!mesh) return;
    mesh.setPeers(memberKey ? memberKey.split(",") : []);
  }, [mesh, memberKey]);

  useEffect(() => {
    if (mesh) mesh.setLocalStream(localStream);
  }, [mesh, localStream]);

  useEffect(() => {
    if (mesh) mesh.setCameraEnabled(cameraEnabled);
  }, [mesh, cameraEnabled]);

  const handleSignal = useCallback(
    (message: SignalMessage) => {
      void mesh?.handleSignal(message.from, message.kind, message.payload);
    },
    [mesh],
  );

  useEffect(() => {
    if (!mesh) return;
    return onSignal(handleSignal);
  }, [mesh, onSignal, handleSignal]);

  return { remoteStreams, peerStates };
}
