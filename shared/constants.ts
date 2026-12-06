/** Tunables shared by the server, the client and the tests. */
export const LIMITS = {
  /** Room codes are 12 URL-safe random chars; this is the minimum accepted on join. */
  roomIdMinLength: 8,
  roomIdMaxLength: 32,
  nameMaxLength: 24,
  chatMaxLength: 500,
  chatHistory: 200,
  videoUrlMaxLength: 2048,
  maxRooms: 200,
  maxMembersPerRoom: 12,
  /** A room with no members is deleted after this long. */
  emptyRoomTtlMs: 10 * 60 * 1000,
  /** A member that stops sending heartbeats is dropped after this long. */
  memberTimeoutMs: 60 * 1000,
} as const;

export const SYNC = {
  /** Ignore micro-stalls shorter than this. */
  bufferGraceMs: 800,
  /** Everyone starts this far in the future so latency differences cancel out. */
  resumeLeadMs: 700,
  /** Show "your connection is slow" and offer to continue without a user. */
  stuckBufferMs: 20_000,
  /** Allow skipping a stuck user after this long. */
  skipAllowedAfterMs: 15_000,
  /** Clock samples kept for the median filter. */
  clockSamples: 5,
  /** How often clients re-ping the server clock. */
  clockSyncIntervalMs: 30_000,
  /** Client-side drift correction cadence. */
  driftCheckMs: 2_000,
  /** Hard-seek threshold in seconds. */
  driftSeekSeconds: 1.5,
  /** Soft-nudge threshold in seconds. */
  driftNudgeSeconds: 0.25,
  /** Playback rate used while nudging. */
  nudgeRate: 0.05,
  /** A seek barrier gives up waiting after this long. */
  barrierTimeoutMs: 10_000,
  /** Controls accepted per member per second. */
  controlBurst: 5,
  chatBurst: 3,
} as const;

export const EVENT = {
  state: "room:state",
  members: "room:members",
  chat: "room:chat",
  chatHistory: "room:chatHistory",
  notice: "room:notice",
  clockPing: "clock:ping",
  clockPong: "clock:pong",
  create: "room:create",
  join: "room:join",
  leave: "room:leave",
  videoSet: "video:set",
  videoLoaded: "video:loaded",
  control: "control",
  bufferStart: "buffer:start",
  bufferReady: "buffer:ready",
  bufferSkip: "buffer:skip",
  barrierReady: "barrier:ready",
  chatSend: "chat:send",
  mediaState: "media:state",
  signal: "signal",
} as const;
