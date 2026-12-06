import { SYNC } from "../../shared/constants.ts";
import type {
  ChatMessage,
  EmbeddedAudio,
  EmbeddedSubtitle,
  MemberInfo,
  PauseReason,
  RoomState,
  RoomStatus,
} from "../../shared/protocol.ts";
import { clampSeek, expectedPosition } from "../../shared/syncMath.ts";

export interface Member {
  /** Public, per-room id. Safe to broadcast. */
  id: string;
  /** Private stable identity used only for reconnect/tab takeover. */
  clientId: string;
  socketId: string;
  name: string;
  color: string;
  joinedAt: number;
  micOn: boolean;
  camOn: boolean;
  videoReady: boolean;
}

export interface Barrier {
  /** Stable id echoed by clients; unlike `version` it does not change while waiting. */
  id: number;
  waiting: Record<string, number>;
  startedAt: number;
  resumeAfter: boolean;
}

export interface RoomCore {
  roomId: string;
  /** Random per room instance. Clients reset version tracking when it changes. */
  epoch: string;
  videoUrl: string | null;
  status: RoomStatus;
  position: number;
  anchorTime: number;
  version: number;
  pauseReason: PauseReason;
  pausedBy: string | null;
  /** memberId -> server timestamp when buffering started. */
  buffering: Record<string, number>;
  barrier: Barrier | null;
  audioLanguage: string | null;
  embeddedSubtitles: EmbeddedSubtitle[];
  embeddedAudio: EmbeddedAudio[];
  duration: number | null;
  members: Record<string, Member>;
  chat: ChatMessage[];
  hostId: string | null;
  updatedAt: number;
  emptySince: number | null;
  /** The room should resume once buffering and the seek barrier clear. */
  pendingResume: boolean;
}

export type ControlErrorCode = "STALE_VERSION" | "NO_VIDEO" | "NOT_IN_ROOM" | "BAD_ACTION";

export interface EngineResult {
  room: RoomCore;
  ok: boolean;
  code?: ControlErrorCode;
}

const EMPTY = {};

export function createRoom(roomId: string, epoch: string, now: number): RoomCore {
  return {
    roomId,
    epoch,
    videoUrl: null,
    status: "idle",
    position: 0,
    anchorTime: now,
    version: 0,
    pauseReason: null,
    pausedBy: null,
    buffering: { ...EMPTY },
    barrier: null,
    audioLanguage: null,
    embeddedSubtitles: [],
    embeddedAudio: [],
    duration: null,
    members: { ...EMPTY },
    chat: [],
    hostId: null,
    updatedAt: now,
    emptySince: now,
    pendingResume: false,
  };
}

function bump(room: RoomCore, patch: Partial<RoomCore>, now: number): RoomCore {
  return { ...room, ...patch, version: room.version + 1, updatedAt: now };
}

export function expected(room: RoomCore, now: number): number {
  return expectedPosition(room, now);
}

const bufferingCount = (room: RoomCore): number => Object.keys(room.buffering).length;

/**
 * Resume only when every automatic wait is over and the room still has both
 * an audience and a video. The resume is anchored in the future so clients
 * with different latencies start together.
 */
function maybeResume(room: RoomCore, now: number): RoomCore {
  if (!room.pendingResume || !room.videoUrl) return room;
  if (bufferingCount(room) > 0 || room.barrier) return room;
  if (Object.keys(room.members).length === 0) return room;
  return bump(
    room,
    {
      status: "playing",
      anchorTime: now + SYNC.resumeLeadMs,
      pauseReason: null,
      pausedBy: null,
      pendingResume: false,
    },
    now,
  );
}

export function addMember(
  room: RoomCore,
  member: Member,
  now: number,
): { room: RoomCore; replacedSocketId?: string; memberId: string } {
  const existing = Object.values(room.members).find((entry) => entry.clientId === member.clientId);
  if (existing) {
    // Same client reconnecting (or a second tab): take over the identity.
    // Any buffering state belonged to the old connection and is cleared so a
    // dead tab cannot keep the room frozen.
    const buffering = { ...room.buffering };
    const bufferingChanged = Object.hasOwn(buffering, existing.id);
    delete buffering[existing.id];
    let barrier = room.barrier;
    let barrierChanged = false;
    if (barrier && Object.hasOwn(barrier.waiting, existing.id)) {
      const waiting = { ...barrier.waiting };
      delete waiting[existing.id];
      barrier = Object.keys(waiting).length > 0 ? { ...barrier, waiting } : null;
      barrierChanged = true;
    }
    let next: RoomCore = {
      ...room,
      members: {
        ...room.members,
        [existing.id]: {
          ...existing,
          socketId: member.socketId,
          name: member.name,
          micOn: false,
          camOn: false,
          videoReady: false,
        },
      },
      updatedAt: now,
    };
    if (bufferingChanged || barrierChanged) next = bump(next, { buffering, barrier }, now);
    next = maybeResume(next, now);
    return { room: next, replacedSocketId: existing.socketId, memberId: existing.id };
  }

  const members = { ...room.members, [member.id]: member };
  return {
    room: {
      ...room,
      members,
      hostId: room.hostId ?? member.id,
      emptySince: null,
      updatedAt: now,
    },
    memberId: member.id,
  };
}

export function removeMember(room: RoomCore, memberId: string, now: number): RoomCore {
  const member = room.members[memberId];
  if (!member) return room;

  const members = { ...room.members };
  delete members[memberId];

  const buffering = { ...room.buffering };
  const wasBuffering = Object.hasOwn(buffering, memberId);
  delete buffering[memberId];

  let barrier = room.barrier;
  if (barrier && Object.hasOwn(barrier.waiting, memberId)) {
    const waiting = { ...barrier.waiting };
    delete waiting[memberId];
    barrier = Object.keys(waiting).length > 0 ? { ...barrier, waiting } : null;
  }

  const hostId =
    room.hostId === memberId
      ? (Object.values(members).sort((a, b) => a.joinedAt - b.joinedAt)[0]?.id ?? null)
      : room.hostId;

  let next: RoomCore = {
    ...room,
    members,
    hostId,
    updatedAt: now,
    emptySince: Object.keys(members).length === 0 ? now : null,
  };

  if (Object.keys(members).length === 0) {
    return { ...next, buffering: {}, barrier: null, pendingResume: false };
  }

  if (wasBuffering || barrier !== room.barrier) {
    next = bump(next, { buffering, barrier }, now);
    next = maybeResume(next, now);
  }
  return next;
}

export function setVideo(
  room: RoomCore,
  url: string,
  byName: string,
  version: number,
  now: number,
): EngineResult {
  if (version !== room.version) return { room, ok: false, code: "STALE_VERSION" };

  const members = Object.fromEntries(
    Object.entries(room.members).map(([id, member]) => [id, { ...member, videoReady: false }]),
  );

  return {
    ok: true,
    room: bump(
      room,
      {
        videoUrl: url,
        status: "paused",
        position: 0,
        anchorTime: now,
        pauseReason: null,
        pausedBy: byName,
        buffering: {},
        barrier: null,
        pendingResume: false,
        embeddedSubtitles: [],
        embeddedAudio: [],
        duration: null,
        members,
      },
      now,
    ),
  };
}

export function applyControl(
  room: RoomCore,
  member: Member,
  action: "play" | "pause" | "seek",
  position: number | undefined,
  version: number,
  now: number,
): EngineResult {
  if (!room.members[member.id]) return { room, ok: false, code: "NOT_IN_ROOM" };
  if (!room.videoUrl) return { room, ok: false, code: "NO_VIDEO" };
  if (version !== room.version) return { room, ok: false, code: "STALE_VERSION" };
  if (action !== "play" && action !== "pause" && action !== "seek") {
    return { room, ok: false, code: "BAD_ACTION" };
  }

  if (action === "pause") {
    return {
      ok: true,
      room: bump(
        room,
        {
          position: expected(room, now),
          anchorTime: now,
          status: "paused",
          pauseReason: "manual",
          pausedBy: member.name,
          barrier: null,
          pendingResume: false,
        },
        now,
      ),
    };
  }

  if (action === "play") {
    if (room.barrier) {
      // A seek is still settling; record the intent instead of cancelling it.
      return { ok: true, room: bump(room, { pendingResume: true }, now) };
    }
    const base: RoomCore = {
      ...room,
      position: expected(room, now),
      anchorTime: now,
      barrier: null,
      pausedBy: null,
      pauseReason: null,
    };
    if (bufferingCount(room) > 0) {
      // Record the intent but keep everyone paused until the room is ready.
      return { ok: true, room: bump(base, { status: "paused", pauseReason: "buffering", pendingResume: true }, now) };
    }
    return { ok: true, room: bump(base, { status: "playing", pendingResume: false }, now) };
  }

  // seek
  const target = clampSeek(position ?? 0, room.duration);
  const resumeAfter = room.status === "playing" || room.pendingResume;
  const waiting = Object.fromEntries(
    Object.entries(room.members)
      .filter(([, m]) => m.videoReady)
      .map(([id]) => [id, now]),
  );
  const newVersion = room.version + 1;
  const barrier: Barrier = { id: newVersion, waiting, startedAt: now, resumeAfter };
  const seeked = bump(
    room,
    {
      position: target,
      anchorTime: now,
      status: "paused",
      pauseReason: "seek",
      pausedBy: member.name,
      buffering: {},
      barrier,
      pendingResume: resumeAfter,
    },
    now,
  );
  return { ok: true, room: maybeResolveBarrier(seeked, now, false) };
}

export function markVideoLoaded(
  room: RoomCore,
  memberId: string,
  duration: number | null,
  now: number,
): RoomCore {
  const member = room.members[memberId];
  if (!member) return room;
  const reported =
    typeof duration === "number" && Number.isFinite(duration) && duration > 0 && duration < 60 * 60 * 24 * 7
      ? duration
      : null;
  // First credible duration wins: one member must not be able to shrink everyone's seek range.
  const effective = room.duration ?? reported;
  const members = { ...room.members, [memberId]: { ...member, videoReady: true } };
  return { ...room, members, duration: effective, updatedAt: now };
}

export function startBuffering(room: RoomCore, memberId: string, now: number): RoomCore {
  if (!room.videoUrl || !room.members[memberId] || Object.hasOwn(room.buffering, memberId)) return room;
  const buffering = { ...room.buffering, [memberId]: now };
  if (room.status === "playing") {
    return bump(
      room,
      {
        buffering,
        position: expected(room, now),
        anchorTime: now,
        status: "paused",
        pauseReason: room.barrier ? "seek" : "buffering",
        pendingResume: true,
      },
      now,
    );
  }
  return bump(room, { buffering }, now);
}

export function finishBuffering(room: RoomCore, memberId: string, now: number): RoomCore {
  if (!Object.hasOwn(room.buffering, memberId)) return room;
  const buffering = { ...room.buffering };
  delete buffering[memberId];
  const next = bump(room, { buffering }, now);
  return maybeResume(next, now);
}

/** Give up on a member stuck buffering for too long. */
export function skipBuffering(room: RoomCore, targetId: string, now: number): EngineResult {
  if (!Object.hasOwn(room.buffering, targetId)) return { room, ok: false, code: "BAD_ACTION" };
  const since = room.buffering[targetId]!;
  if (now - since < SYNC.skipAllowedAfterMs) return { room, ok: false, code: "BAD_ACTION" };
  const buffering = { ...room.buffering };
  delete buffering[targetId];
  return { ok: true, room: maybeResume(bump(room, { buffering }, now), now) };
}

export function barrierReady(
  room: RoomCore,
  memberId: string,
  barrierId: number,
  now: number,
): RoomCore {
  const barrier = room.barrier;
  if (!barrier || barrier.id !== barrierId || !Object.hasOwn(barrier.waiting, memberId)) return room;
  const waiting = { ...barrier.waiting };
  delete waiting[memberId];
  if (Object.keys(waiting).length > 0) {
    return bump(room, { barrier: { ...barrier, waiting } }, now);
  }
  return maybeResume(bump(room, { barrier: null }, now), now);
}

function maybeResolveBarrier(room: RoomCore, now: number, force: boolean): RoomCore {
  const barrier = room.barrier;
  if (!barrier) return room;
  if (!force && Object.keys(barrier.waiting).length > 0) return room;
  return maybeResume(bump(room, { barrier: null }, now), now);
}

/** Periodic maintenance. Returns a changed flag so the caller only broadcasts real updates. */
export function tick(room: RoomCore, now: number): { room: RoomCore; changed: boolean } {
  if (room.barrier && now - room.barrier.startedAt >= SYNC.barrierTimeoutMs) {
    return { room: maybeResolveBarrier(room, now, true), changed: true };
  }
  return { room, changed: false };
}

export function updateMedia(
  room: RoomCore,
  memberId: string,
  micOn: boolean,
  camOn: boolean,
): RoomCore {
  const member = room.members[memberId];
  if (!member) return room;
  return {
    ...room,
    members: { ...room.members, [memberId]: { ...member, micOn, camOn } },
  };
}

/** The chosen audio language is room-wide, but only browsers exposing audio tracks can apply it. */
export function selectAudioLanguage(room: RoomCore, language: string, now: number): RoomCore {
  if (room.audioLanguage === language) return room;
  return bump(room, { audioLanguage: language }, now);
}

/** Subtitle and audio tracks found inside the current video by the server-side probe. */
export function setEmbeddedTracks(
  room: RoomCore,
  tracks: { audio: EmbeddedAudio[]; subtitles: EmbeddedSubtitle[] },
  now: number,
): RoomCore {
  const audio = tracks.audio.slice(0, 8);
  const subtitles = tracks.subtitles.slice(0, 8);
  if (
    JSON.stringify(room.embeddedAudio) === JSON.stringify(audio) &&
    JSON.stringify(room.embeddedSubtitles) === JSON.stringify(subtitles)
  ) {
    return room;
  }
  return bump(room, { embeddedAudio: audio, embeddedSubtitles: subtitles }, now);
}

export function addChat(room: RoomCore, message: ChatMessage, cap: number): RoomCore {
  const chat = [...room.chat, message];
  if (chat.length > cap) chat.splice(0, chat.length - cap);
  return { ...room, chat };
}

export function publicMembers(room: RoomCore): MemberInfo[] {
  return Object.values(room.members)
    .sort((a, b) => a.joinedAt - b.joinedAt)
    .map((member) => ({
      id: member.id,
      name: member.name,
      color: member.color,
      joinedAt: member.joinedAt,
      micOn: member.micOn,
      camOn: member.camOn,
      videoReady: member.videoReady,
      isHost: member.id === room.hostId,
    }));
}

export function publicState(room: RoomCore, now: number): RoomState {
  const nameOf = (id: string): string => room.members[id]?.name ?? "Someone";
  return {
    roomId: room.roomId,
    epoch: room.epoch,
    videoUrl: room.videoUrl,
    status: room.status,
    position: room.position,
    anchorTime: room.anchorTime,
    version: room.version,
    pauseReason: room.pauseReason,
    pausedBy: room.pausedBy,
    buffering: Object.entries(room.buffering)
      .sort(([, a], [, b]) => a - b)
      .map(([id, since]) => ({ id, name: nameOf(id), since })),
    resumeAt: room.status === "playing" && room.anchorTime > now ? room.anchorTime : null,
    barrier: room.barrier
      ? {
          id: room.barrier.id,
          reason: "seek",
          waitingFor: Object.keys(room.barrier.waiting).map(nameOf),
          startedAt: room.barrier.startedAt,
        }
      : null,
    audioLanguage: room.audioLanguage,
    embeddedSubtitles: room.embeddedSubtitles,
    embeddedAudio: room.embeddedAudio,
    pendingResume: room.pendingResume,
    updatedAt: room.updatedAt,
  };
}
