/** Wire protocol shared by the Socket.IO server and the React client. */

export type RoomStatus = "idle" | "playing" | "paused";
export type PauseReason = "manual" | "buffering" | "seek" | null;

export interface MemberInfo {
  id: string;
  name: string;
  color: string;
  joinedAt: number;
  micOn: boolean;
  camOn: boolean;
  videoReady: boolean;
  isHost: boolean;
}

export interface BufferingMember {
  id: string;
  name: string;
  /** Server timestamp of when buffering started. */
  since: number;
}

export interface EmbeddedSubtitle {
  /** Subtitle ordinal: the N in ffmpeg's `-map 0:s:N`. */
  index: number;
  language: string;
  title: string;
}

export interface EmbeddedAudio {
  /** Audio ordinal: the N in ffmpeg's `-map 0:a:N`. */
  index: number;
  language: string;
  title: string;
  /** Track start relative to the video's start, in seconds. */
  startOffset: number;
}

export interface SeekBarrier {
  id: number;
  reason: "seek";
  waitingFor: string[];
  startedAt: number;
}

/** Broadcast snapshot. `anchorTime` is always server clock milliseconds. */
export interface RoomState {
  roomId: string;
  /** Random per room instance; clients reset version tracking when it changes. */
  epoch: string;
  videoUrl: string | null;
  status: RoomStatus;
  /** Seconds of playback at `anchorTime`. */
  position: number;
  anchorTime: number;
  version: number;
  pauseReason: PauseReason;
  pausedBy: string | null;
  buffering: BufferingMember[];
  /** Scheduled resume time (server ms) or null. */
  resumeAt: number | null;
  barrier: SeekBarrier | null;
  /** Language code chosen in the room, applied by browsers that expose audio tracks. */
  audioLanguage: string | null;
  /** Subtitle tracks embedded in the current video, listed after probing. */
  embeddedSubtitles: EmbeddedSubtitle[];
  /** Audio tracks embedded in the current video, listed after probing. */
  embeddedAudio: EmbeddedAudio[];
  /** The room will resume once buffering and the seek barrier clear. */
  pendingResume: boolean;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  authorId: string;
  authorName: string;
  color: string;
  text: string;
  at: number;
}

export interface Notice {
  id: string;
  text: string;
  level: "info" | "warn" | "error";
  at: number;
}

export type JoinErrorCode =
  | "ROOM_NOT_FOUND"
  | "ROOM_FULL"
  | "BAD_NAME"
  | "BAD_ROOM_ID"
  | "RATE_LIMITED"
  | "SERVER_FULL";

export interface JoinAck {
  ok: boolean;
  error?: string;
  code?: JoinErrorCode;
  roomId?: string;
  /** Private stable identity; the client stores it for reconnects. */
  clientId?: string;
  /** Public per-room id others use to signal this member. */
  memberId?: string;
  state?: RoomState;
  members?: MemberInfo[];
  chat?: ChatMessage[];
  serverTime?: number;
}

export type ControlErrorCode =
  | "STALE_VERSION"
  | "NO_VIDEO"
  | "NOT_IN_ROOM"
  | "RATE_LIMITED"
  | "BAD_ACTION";

export interface ControlAck {
  ok: boolean;
  error?: string;
  code?: ControlErrorCode;
  state?: RoomState;
}

export interface MediaState {
  micOn: boolean;
  camOn: boolean;
}

export type SignalKind = "offer" | "answer" | "ice";

export interface SignalMessage {
  from: string;
  kind: SignalKind;
  payload: unknown;
}

export interface ClientToServerEvents {
  "room:create": (
    payload: { name: string; clientId?: string },
    ack: (result: JoinAck) => void,
  ) => void;
  "room:join": (
    payload: { roomId: string; clientId: string; name: string },
    ack: (result: JoinAck) => void,
  ) => void;
  "room:leave": () => void;
  "video:set": (payload: { url: string; version: number }, ack?: (result: ControlAck) => void) => void;
  "video:loaded": (payload: { duration: number | null }) => void;
  control: (
    payload: { action: "play" | "pause" | "seek"; position?: number; version: number },
    ack?: (result: ControlAck) => void,
  ) => void;
  "buffer:start": () => void;
  "buffer:ready": () => void;
  "buffer:skip": (payload: { targetId: string }) => void;
  "barrier:ready": (payload: { barrierId: number }) => void;
  "chat:send": (payload: { text: string }, ack?: (result: { ok: boolean; error?: string }) => void) => void;
  "media:state": (payload: MediaState) => void;
  "audio:select": (payload: { language: string }) => void;
  "subtitle:extract": (
    payload: { trackIndex: number },
    ack?: (result: { ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }) => void,
  ) => void;
  "audio:extract": (
    payload: { trackIndex: number },
    ack?: (result: { ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }) => void,
  ) => void;
  signal: (payload: { to: string; kind: SignalKind; payload: unknown }) => void;
  "clock:ping": (t0: number) => void;
}

export interface ServerToClientEvents {
  "room:state": (state: RoomState, serverTime: number) => void;
  "room:members": (members: MemberInfo[]) => void;
  "room:chat": (message: ChatMessage) => void;
  "room:chatHistory": (messages: ChatMessage[]) => void;
  "room:notice": (notice: Notice) => void;
  "clock:pong": (t0: number, serverTime: number) => void;
  "subtitle:ready": (payload: { trackIndex: number; url?: string; error?: string }) => void;
  "audio:ready": (payload: { trackIndex: number; url?: string; error?: string }) => void;
  "tracks:progress": (payload: { percent: number; etaSec: number | null; stalled?: boolean }) => void;
  signal: (message: SignalMessage) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  clientId?: string;
  memberId?: string;
  roomId?: string;
  name?: string;
}

export interface TurnCredentials {
  iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
  ttlSeconds: number;
}
