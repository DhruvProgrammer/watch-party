import type { SignalKind } from "../../../shared/protocol.ts";

interface PeerMeshOptions {
  selfId: string;
  sendSignal: (to: string, kind: SignalKind, payload: unknown) => void;
  onRemoteStream: (peerId: string, stream: MediaStream | null) => void;
  onPeerState?: (peerId: string, state: RTCPeerConnectionState) => void;
}

interface PeerEntry {
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  audioSender: RTCRtpSender;
  videoSender: RTCRtpSender;
  remoteStream: MediaStream;
}

/** Keeping video off beyond this many peers protects weak uploads. */
const MAX_VIDEO_PEERS = 4;

/**
 * Full-mesh WebRTC with the "perfect negotiation" pattern.
 * Signaling rides on the room's Socket.IO connection; media stays peer to peer.
 */
export class PeerMesh {
  private readonly peers = new Map<string, PeerEntry>();
  private iceServers: RTCIceServer[] = [];
  private localStream: MediaStream | null = null;
  private cameraEnabled = true;
  private closed = false;

  constructor(private readonly options: PeerMeshOptions) {}

  setIceServers(servers: RTCIceServer[]): void {
    this.iceServers = servers;
    // Peers created before /api/turn resolved must still get STUN/TURN.
    for (const entry of this.peers.values()) {
      try {
        entry.pc.setConfiguration({ iceServers: servers });
      } catch {
        // older browsers: the next peer will use the new config
      }
    }
  }

  setPeers(ids: readonly string[]): void {
    const wanted = new Set(ids.filter((id) => id !== this.options.selfId));
    for (const id of [...this.peers.keys()]) {
      if (!wanted.has(id)) this.closePeer(id);
    }
    for (const id of wanted) {
      if (!this.peers.has(id)) this.createPeer(id);
    }
    this.applyTracks();
  }

  setLocalStream(stream: MediaStream | null): void {
    this.localStream = stream;
    this.applyTracks();
  }

  setCameraEnabled(enabled: boolean): void {
    this.cameraEnabled = enabled;
    this.applyTracks();
  }

  private createPeer(peerId: string): void {
    if (this.closed) return;
    const pc = new RTCPeerConnection({
      iceServers: this.iceServers,
      bundlePolicy: "max-bundle",
    });
    // Both sides must agree on exactly one polite peer for a given pair.
    const polite = this.options.selfId > peerId;
    const audioTx = pc.addTransceiver("audio", { direction: "sendrecv" });
    const videoTx = pc.addTransceiver("video", { direction: "sendrecv" });
    const entry: PeerEntry = {
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      isSettingRemoteAnswerPending: false,
      pendingCandidates: [],
      audioSender: audioTx.sender,
      videoSender: videoTx.sender,
      remoteStream: new MediaStream(),
    };

    pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) this.options.sendSignal(peerId, "ice", candidate.toJSON());
    };

    pc.onnegotiationneeded = async () => {
      try {
        entry.makingOffer = true;
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.options.sendSignal(peerId, "offer", pc.localDescription.toJSON());
        }
      } catch (error) {
        console.warn("WebRTC negotiation failed", error);
      } finally {
        entry.makingOffer = false;
      }
    };

    pc.ontrack = (event) => {
      entry.remoteStream.addTrack(event.track);
      event.track.onended = () => {
        entry.remoteStream.removeTrack(event.track);
        this.options.onRemoteStream(peerId, entry.remoteStream);
      };
      this.options.onRemoteStream(peerId, entry.remoteStream);
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === "failed") pc.restartIce();
    };

    pc.onconnectionstatechange = () => {
      this.options.onPeerState?.(peerId, pc.connectionState);
      // Under load, replaceTrack can land before negotiation finishes and the
      // sender never starts. Re-applying once connected kicks the RTP flowing.
      if (pc.connectionState === "connected") this.applyTracks();
    };

    this.peers.set(peerId, entry);
  }

  async handleSignal(from: string, kind: SignalKind, payload: unknown): Promise<void> {
    if (this.closed) return;
    if (!this.peers.has(from)) this.createPeer(from);
    const entry = this.peers.get(from);
    if (!entry) return;
    const pc = entry.pc;

    try {
      if (kind === "ice") {
        const candidate = payload as RTCIceCandidateInit;
        if (!candidate || typeof candidate.candidate !== "string") return;
        if (!pc.remoteDescription) {
          entry.pendingCandidates.push(candidate);
          return;
        }
        try {
          await pc.addIceCandidate(candidate);
        } catch (error) {
          if (!entry.ignoreOffer) throw error;
        }
        return;
      }

      const description = payload as RTCSessionDescriptionInit;
      if (!description || typeof description.type !== "string" || typeof description.sdp !== "string") {
        return;
      }
      const readyForOffer =
        !entry.makingOffer && (pc.signalingState === "stable" || entry.isSettingRemoteAnswerPending);
      const offerCollision = description.type === "offer" && !readyForOffer;
      entry.ignoreOffer = !entry.polite && offerCollision;
      if (entry.ignoreOffer) return;

      entry.isSettingRemoteAnswerPending = description.type === "answer";
      await pc.setRemoteDescription(description);
      entry.isSettingRemoteAnswerPending = false;

      for (const candidate of entry.pendingCandidates.splice(0)) {
        try {
          await pc.addIceCandidate(candidate);
        } catch (error) {
          if (!entry.ignoreOffer) console.warn("ICE candidate rejected", error);
        }
      }

      if (description.type === "offer") {
        await pc.setLocalDescription();
        if (pc.localDescription) {
          this.options.sendSignal(from, "answer", pc.localDescription.toJSON());
        }
      }
    } catch (error) {
      console.warn("WebRTC signal handling failed", error);
    }
  }

  private applyTracks(): void {
    const audio = this.localStream?.getAudioTracks()[0] ?? null;
    const video = this.localStream?.getVideoTracks()[0] ?? null;
    let videoBudget = MAX_VIDEO_PEERS;
    for (const entry of this.peers.values()) {
      void entry.audioSender.replaceTrack(audio).catch(() => undefined);
      const sendVideo = this.cameraEnabled && video !== null && videoBudget > 0;
      if (sendVideo) videoBudget -= 1;
      void entry.videoSender.replaceTrack(sendVideo ? video : null).catch(() => undefined);
    }
  }

  private closePeer(peerId: string): void {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    this.peers.delete(peerId);
    entry.pc.onicecandidate = null;
    entry.pc.onnegotiationneeded = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    entry.pc.close();
    this.options.onPeerState?.(peerId, "closed");
    this.options.onRemoteStream(peerId, null);
  }

  close(): void {
    this.closed = true;
    for (const id of [...this.peers.keys()]) this.closePeer(id);
  }
}
