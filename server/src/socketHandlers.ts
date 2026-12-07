import { nanoid } from "nanoid";
import type { Server, Socket } from "socket.io";
import { LIMITS, SYNC } from "../../shared/constants.ts";
import type {
  ChatMessage,
  ClientToServerEvents,
  ControlAck,
  EmbeddedAudio,
  EmbeddedSubtitle,
  InterServerEvents,
  JoinAck,
  ServerToClientEvents,
  SocketData,
} from "../../shared/protocol.ts";
import type { AppConfig } from "./config.ts";
import { KeyedRateLimiter, TokenBucket } from "./rateLimit.ts";
import type { RoomManager } from "./rooms.ts";
import { isSignalKind, isValidSignalPayload } from "./signaling.ts";
import {
  audioExists,
  audioUrl,
  extractMediaTracks,
  probeMediaTracks,
  subtitleExists,
  subtitleUrl,
  type ExtractionProgress,
} from "./subtitles.ts";
import {
  addChat,
  addMember,
  applyControl,
  barrierReady,
  finishBuffering,
  markVideoLoaded,
  publicMembers,
  publicState,
  removeMember,
  setVideo,
  skipBuffering,
  startBuffering,
  selectAudioLanguage,
  setEmbeddedTracks,
  updateMedia,
  type Member,
  type RoomCore,
} from "./syncEngine.ts";
import {
  isFiniteNumber,
  isPlainObject,
  sanitizeChat,
  validateClientId,
  validateName,
  validateRoomId,
  validateVideoUrl,
} from "./validate.ts";

export type WatchServer = Server<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;
export type WatchSocket = Socket<ClientToServerEvents, ServerToClientEvents, InterServerEvents, SocketData>;

const MEMBER_COLORS = [
  "#f87171",
  "#fb923c",
  "#fbbf24",
  "#a3e635",
  "#34d399",
  "#22d3ee",
  "#60a5fa",
  "#a78bfa",
  "#f472b6",
];

function colorFor(id: string): string {
  let hash = 0;
  for (let index = 0; index < id.length; index += 1) {
    hash = (hash * 31 + id.charCodeAt(index)) >>> 0;
  }
  return MEMBER_COLORS[hash % MEMBER_COLORS.length]!;
}

function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function respond<T>(ack: ((result: T) => void) | undefined, result: T): void {
  if (typeof ack === "function") ack(result);
}

function controlErrorText(code: ControlAck["code"]): string {
  switch (code) {
    case "STALE_VERSION":
      return "Someone else acted first; syncing to the room.";
    case "NO_VIDEO":
      return "Load a video first.";
    case "RATE_LIMITED":
      return "Slow down a little.";
    case "NOT_IN_ROOM":
      return "Join a room first.";
    default:
      return "That action could not be applied.";
  }
}

export function registerSocketHandlers(
  io: WatchServer,
  rooms: RoomManager,
  config: AppConfig,
  now: () => number = Date.now,
): void {
  const joinLimiter = new KeyedRateLimiter(30, 2);  const createLimiter = new KeyedRateLimiter(5, 0.2);
  const ipChatLimiter = new KeyedRateLimiter(240, 120);
  const ipControlLimiter = new KeyedRateLimiter(240, 120);
  const ipVideoLimiter = new KeyedRateLimiter(30, 5);
  const ipMiscLimiter = new KeyedRateLimiter(120, 60);
  const ipSignalLimiter = new KeyedRateLimiter(600, 300);
  /** videoUrl -> the single running pass that extracts every track of that file. */
  const extractionJobs = new Map<string, Promise<void>>();
  const MAX_EXTRACTION_JOBS = 2;

  /** Latest progress per movie URL, so late joiners and open menus can render it. */
  const progressByUrl = new Map<
    string,
    { percent: number; etaSec: number | null; at: number; stalled: boolean }
  >();
  /** Duration from the header probe, used to turn ffmpeg progress into a percent. */
  const durations = new Map<string, number>();

  const emitProgress = (
    videoUrl: string,
    payload: { percent: number; etaSec: number | null; stalled?: boolean },
  ): void => {
    for (const target of rooms.all()) {
      if (target.videoUrl !== videoUrl) continue;
      io.to(target.roomId).emit("tracks:progress", payload);
    }
  };

  /** Start (or join) the one-pass extraction for a movie, then tell every room on it. */
  const ensureTracks = (
    videoUrl: string,
    audio: EmbeddedAudio[],
    subtitles: EmbeddedSubtitle[],
    durationSec: number | null,
  ): "started" | "running" | "busy" => {
    if (extractionJobs.has(videoUrl)) return "running";
    if (extractionJobs.size >= MAX_EXTRACTION_JOBS) return "busy";
    const job = (async () => {
      let failed = false;
      const onProgress = (progress: ExtractionProgress): void => {
        if (!rooms.all().some((room) => room.videoUrl === videoUrl)) return;
        progressByUrl.set(videoUrl, { ...progress, at: Date.now(), stalled: false });
        emitProgress(videoUrl, progress);
      };
      const stallTimer = setInterval(() => {
        const stored = progressByUrl.get(videoUrl);
        if (!stored || stored.stalled) return;
        if (Date.now() - stored.at < 20_000) return;
        stored.stalled = true;
        emitProgress(videoUrl, {
          percent: stored.percent,
          etaSec: stored.etaSec,
          stalled: true,
        });
      }, 5_000);
      try {
        await extractMediaTracks(videoUrl, audio, subtitles, { durationSec, onProgress });
      } catch {
        failed = true;
      } finally {
        clearInterval(stallTimer);
        extractionJobs.delete(videoUrl);
      }
      // 100 is only real once the pass succeeded and the files were renamed.
      if (!failed) emitProgress(videoUrl, { percent: 100, etaSec: 0 });
      progressByUrl.delete(videoUrl);
      // Every room currently on this movie gets every track, not just the one that asked.
      for (const target of rooms.all()) {
        if (target.videoUrl !== videoUrl) continue;
        for (const track of audio) {
          io.to(target.roomId).emit(
            "audio:ready",
            failed
              ? { trackIndex: track.index, error: "Could not extract that audio track." }
              : { trackIndex: track.index, url: audioUrl(target.roomId, track.index) },
          );
        }
        for (const track of subtitles) {
          io.to(target.roomId).emit(
            "subtitle:ready",
            failed
              ? { trackIndex: track.index, error: "Could not extract that subtitle track." }
              : { trackIndex: track.index, url: subtitleUrl(target.roomId, track.index) },
          );
        }
      }
    })();
    extractionJobs.set(videoUrl, job);
    return "started";
  };
  const buckets = new WeakMap<
    WatchSocket,
    {
      control: TokenBucket;
      chat: TokenBucket;
      video: TokenBucket;
      misc: TokenBucket;
      signal: TokenBucket;
    }
  >();

  /**
   * Behind Caddy the socket address is the proxy. With one trusted proxy the
   * rightmost X-Forwarded-For entry is the real client; earlier entries are
   * client-supplied and must not be trusted.
   */
  const addressOf = (socket: WatchSocket): string => {
    if (config.trustProxy) {
      const forwarded = socket.handshake.headers["x-forwarded-for"];
      const header = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.trim();
      if (header) {
        const parts = header.split(",").map((part) => part.trim()).filter(Boolean);
        const last = parts[parts.length - 1];
        if (last) return last;
      }
    }
    return socket.handshake.address;
  };

  const pushState = (room: RoomCore): void => {
    io.to(room.roomId).emit("room:state", publicState(room, now()), now());
  };
  const pushMembers = (room: RoomCore): void => {
    io.to(room.roomId).emit("room:members", publicMembers(room));
  };
  const commit = (room: RoomCore): void => {
    rooms.set(room);
    pushState(room);
    pushMembers(room);
  };
  const notice = (roomId: string, text: string, level: "info" | "warn" | "error" = "info"): void => {
    io.to(roomId).emit("room:notice", { id: nanoid(8), text, level, at: now() });
  };

  const roomOf = (socket: WatchSocket): RoomCore | undefined =>
    socket.data.roomId ? rooms.get(socket.data.roomId) : undefined;

  const memberOf = (socket: WatchSocket): Member | undefined => {
    const room = roomOf(socket);
    const memberId = socket.data.memberId;
    return room && memberId ? room.members[memberId] : undefined;
  };

  /** Remove this socket's member from its room. Safe against reconnects (socket id check). */
  const detach = (socket: WatchSocket): void => {
    const room = roomOf(socket);
    const memberId = socket.data.memberId;
    socket.data.roomId = undefined;
    socket.data.clientId = undefined;
    socket.data.memberId = undefined;
    socket.data.name = undefined;
    if (!room || !memberId) return;
    const member = room.members[memberId];
    if (!member || member.socketId !== socket.id) return;
    const next = removeMember(room, memberId, now());
    rooms.set(next);
    socket.leave(next.roomId);
    pushState(next);
    pushMembers(next);
    notice(next.roomId, `${member.name} left`, "info");
  };

  const attach = (
    socket: WatchSocket,
    room: RoomCore,
    clientId: string,
    name: string,
    ack: ((result: JoinAck) => void) | undefined,
  ): void => {
    const isKnown = Object.values(room.members).some((entry) => entry.clientId === clientId);
    if (!isKnown && Object.keys(room.members).length >= config.maxMembersPerRoom) {
      respond(ack, { ok: false, code: "ROOM_FULL", error: "This room is full." });
      return;
    }
    const member: Member = {
      id: nanoid(12),
      clientId,
      socketId: socket.id,
      name,
      color: colorFor(clientId),
      joinedAt: now(),
      micOn: false,
      camOn: false,
      videoReady: false,
    };
    const { room: next, replacedSocketId, memberId } = addMember(room, member, now());
    rooms.set(next);
    if (replacedSocketId && replacedSocketId !== socket.id) {
      const old = io.sockets.sockets.get(replacedSocketId);
      if (old) {
        old.leave(next.roomId);
        old.emit("room:notice", {
          id: nanoid(8),
          text: "You joined from another tab or device, so this tab was disconnected.",
          level: "warn",
          at: now(),
        });
        old.disconnect(true);
      }
    }
    socket.data.roomId = next.roomId;
    socket.data.clientId = clientId;
    socket.data.memberId = memberId;
    socket.data.name = name;
    socket.join(next.roomId);
    respond(ack, {
      ok: true,
      roomId: next.roomId,
      clientId,
      memberId,
      state: publicState(next, now()),
      members: publicMembers(next),
      chat: next.chat,
      serverTime: now(),
    });
    pushState(next);
    pushMembers(next);
    const storedProgress = next.videoUrl ? progressByUrl.get(next.videoUrl) : undefined;
    if (storedProgress) {
      socket.emit("tracks:progress", {
        percent: storedProgress.percent,
        etaSec: storedProgress.etaSec,
        stalled: storedProgress.stalled || undefined,
      });
    }
    notice(next.roomId, `${name} joined`, "info");
  };

  io.on("connection", (socket) => {
    buckets.set(socket, {
      control: new TokenBucket(SYNC.controlBurst, SYNC.controlBurst),
      chat: new TokenBucket(SYNC.chatBurst, SYNC.chatBurst),
      video: new TokenBucket(2, 0.5),
      misc: new TokenBucket(15, 5),
      signal: new TokenBucket(40, 20),
    });

    socket.on("clock:ping", (t0) => {
      if (!isFiniteNumber(t0)) return;
      socket.emit("clock:pong", t0, now());
    });

    socket.on("room:create", (payload, ack) => {
      if (!createLimiter.allow(addressOf(socket))) {
        respond(ack, { ok: false, code: "RATE_LIMITED", error: "Too many attempts. Wait a moment." });
        return;
      }
      if (!isPlainObject(payload)) {
        respond(ack, { ok: false, code: "BAD_NAME", error: "Pick a display name." });
        return;
      }
      const name = validateName(payload.name);
      if (!name) {
        respond(ack, { ok: false, code: "BAD_NAME", error: "Pick a name between 1 and 24 characters." });
        return;
      }
      const clientId = validateClientId(payload.clientId) ?? nanoid(12);
      detach(socket);
      const room = rooms.create();
      if (!room) {
        respond(ack, { ok: false, code: "SERVER_FULL", error: "The server is at capacity. Try again soon." });
        return;
      }
      attach(socket, room, clientId, name, ack);
    });

    socket.on("room:join", (payload, ack) => {
      if (!joinLimiter.allow(addressOf(socket))) {
        respond(ack, { ok: false, code: "RATE_LIMITED", error: "Too many attempts. Wait a moment." });
        return;
      }
      if (!isPlainObject(payload)) {
        respond(ack, { ok: false, code: "BAD_ROOM_ID", error: "That room code is not valid." });
        return;
      }
      const roomId = validateRoomId(payload.roomId);
      const clientId = validateClientId(payload.clientId);
      const name = validateName(payload.name);
      if (!roomId) {
        respond(ack, { ok: false, code: "BAD_ROOM_ID", error: "That room code is not valid." });
        return;
      }
      if (!clientId) {
        respond(ack, { ok: false, code: "BAD_NAME", error: "Refresh the page and try again." });
        return;
      }
      if (!name) {
        respond(ack, { ok: false, code: "BAD_NAME", error: "Pick a name between 1 and 24 characters." });
        return;
      }
      const room = rooms.get(roomId);
      if (!room) {
        respond(ack, { ok: false, code: "ROOM_NOT_FOUND", error: "That room does not exist (or expired)." });
        return;
      }
      detach(socket);
      attach(socket, room, clientId, name, ack);
    });

    socket.on("room:leave", () => {
      detach(socket);
    });

    socket.on("video:set", (payload, ack) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) {
        respond(ack, { ok: false, code: "NOT_IN_ROOM", error: controlErrorText("NOT_IN_ROOM") });
        return;
      }
      if (!buckets.get(socket)!.video.tryRemove() || !ipVideoLimiter.allow(addressOf(socket))) {
        respond(ack, { ok: false, code: "RATE_LIMITED", error: controlErrorText("RATE_LIMITED") });
        return;
      }
      if (!isPlainObject(payload) || !isFiniteNumber(payload.version)) {
        respond(ack, { ok: false, code: "BAD_ACTION", error: "Malformed video request." });
        return;
      }
      const validation = validateVideoUrl(payload.url, {
        allowPrivateHosts: config.allowPrivateMedia,
      });
      if (!validation.ok) {
        respond(ack, { ok: false, code: "BAD_ACTION", error: validation.error });
        return;
      }
      const previousVideoUrl = room.videoUrl;
      const result = setVideo(room, validation.url, member.name, payload.version, now());
      if (!result.ok) {
        respond(ack, {
          ok: false,
          code: result.code,
          error: controlErrorText(result.code),
          state: publicState(room, now()),
        });
        if (result.code === "STALE_VERSION") socket.emit("room:state", publicState(room, now()), now());
        return;
      }
      commit(result.room);
      if (previousVideoUrl) {
        progressByUrl.delete(previousVideoUrl);
        durations.delete(previousVideoUrl);
      }
      notice(room.roomId, `${member.name} loaded a new video`, "info");
      respond(ack, { ok: true, state: publicState(result.room, now()) });

      // Probe is cheap (header only). Then start ONE pass that pulls every track
      // out, so a language switch usually finds the file already prepared.
      void probeMediaTracks(validation.url)
        .then(async (tracks) => {
          const current = rooms.get(room.roomId);
          if (!current || current.videoUrl !== validation.url) return;
          const next = setEmbeddedTracks(current, tracks, now());
          if (next.version !== current.version) commit(next);
          const latest = rooms.get(room.roomId) ?? next;
          if (tracks.durationSec !== null) durations.set(validation.url, tracks.durationSec);
          const total = latest.embeddedAudio.length + latest.embeddedSubtitles.length;
          if (total === 0) return;
          const [audioCached, subtitlesCached] = await Promise.all([
            Promise.all(
              latest.embeddedAudio.map((track) => audioExists(validation.url, track.index)),
            ),
            Promise.all(
              latest.embeddedSubtitles.map((track) => subtitleExists(validation.url, track.index)),
            ),
          ]);
          if (audioCached.every(Boolean) && subtitlesCached.every(Boolean)) {
            // Same movie seen before: announce the cached files right away.
            for (const track of latest.embeddedAudio) {
              io.to(latest.roomId).emit("audio:ready", {
                trackIndex: track.index,
                url: audioUrl(latest.roomId, track.index),
              });
            }
            for (const track of latest.embeddedSubtitles) {
              io.to(latest.roomId).emit("subtitle:ready", {
                trackIndex: track.index,
                url: subtitleUrl(latest.roomId, track.index),
              });
            }
            return;
          }
          if (!config.prepareTracksOnLoad) return;
          ensureTracks(validation.url, latest.embeddedAudio, latest.embeddedSubtitles, tracks.durationSec);
        })
        .catch(() => undefined);
    });

    socket.on("video:loaded", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove() || !ipMiscLimiter.allow(addressOf(socket))) return;
      const duration =
        isPlainObject(payload) && isFiniteNumber(payload.duration) ? payload.duration : null;
      const next = markVideoLoaded(room, member.id, duration, now());
      rooms.set(next);
      if (next.version !== room.version) pushState(next);
      pushMembers(next);
    });

    socket.on("control", (payload, ack) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) {
        respond(ack, { ok: false, code: "NOT_IN_ROOM", error: controlErrorText("NOT_IN_ROOM") });
        return;
      }
      if (!buckets.get(socket)!.control.tryRemove() || !ipControlLimiter.allow(addressOf(socket))) {
        respond(ack, { ok: false, code: "RATE_LIMITED", error: controlErrorText("RATE_LIMITED") });
        return;
      }
      if (!isPlainObject(payload) || !isFiniteNumber(payload.version)) {
        respond(ack, { ok: false, code: "BAD_ACTION", error: "Malformed control." });
        return;
      }
      const action = payload.action;
      if (action !== "play" && action !== "pause" && action !== "seek") {
        respond(ack, { ok: false, code: "BAD_ACTION", error: "Unknown action." });
        return;
      }
      const position = isFiniteNumber(payload.position) ? payload.position : undefined;
      const result = applyControl(room, member, action, position, payload.version, now());
      if (!result.ok) {
        respond(ack, {
          ok: false,
          code: result.code,
          error: controlErrorText(result.code),
          state: publicState(room, now()),
        });
        if (result.code === "STALE_VERSION") socket.emit("room:state", publicState(room, now()), now());
        return;
      }
      commit(result.room);
      const verb =
        action === "play"
          ? "pressed play"
          : action === "pause"
            ? "paused"
            : `jumped to ${formatTime(result.room.position)}`;
      notice(result.room.roomId, `${member.name} ${verb}`, "info");
      respond(ack, { ok: true, state: publicState(result.room, now()) });
    });

    socket.on("buffer:start", () => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove()) return;
      const next = startBuffering(room, member.id, now());
      if (next.version === room.version) return;
      commit(next);
      if (next.status === "paused" && next.pauseReason === "buffering") {
        notice(next.roomId, `Waiting for ${member.name}…`, "warn");
      }
    });

    socket.on("buffer:ready", () => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove()) return;
      const next = finishBuffering(room, member.id, now());
      if (next.version === room.version) return;
      commit(next);
    });

    socket.on("buffer:skip", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove() || !ipMiscLimiter.allow(addressOf(socket))) return;
      if (!isPlainObject(payload) || typeof payload.targetId !== "string") return;
      if (!Object.hasOwn(room.members, payload.targetId)) return;
      const target = room.members[payload.targetId]!;
      const result = skipBuffering(room, payload.targetId, now());
      if (!result.ok) {
        notice(room.roomId, "Can't continue without them yet.", "warn");
        return;
      }
      commit(result.room);
      notice(result.room.roomId, `Continuing without ${target?.name ?? "a member"}`, "warn");
    });

    socket.on("barrier:ready", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove()) return;
      if (!isPlainObject(payload) || !isFiniteNumber(payload.barrierId)) return;
      const next = barrierReady(room, member.id, payload.barrierId, now());
      if (next.version === room.version) return;
      commit(next);
    });

    socket.on("chat:send", (payload, ack) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) {
        respond(ack, { ok: false, error: "Join a room first." });
        return;
      }
      if (!buckets.get(socket)!.chat.tryRemove() || !ipChatLimiter.allow(addressOf(socket))) {
        respond(ack, { ok: false, error: "You're sending messages too fast." });
        return;
      }
      const text = sanitizeChat(isPlainObject(payload) ? payload.text : undefined);
      if (!text) {
        respond(ack, { ok: false, error: "Message is empty." });
        return;
      }
      const message: ChatMessage = {
        id: nanoid(10),
        authorId: member.id,
        authorName: member.name,
        color: member.color,
        text,
        at: now(),
      };
      const next = addChat(room, message, LIMITS.chatHistory);
      rooms.set(next);
      io.to(next.roomId).emit("room:chat", message);
      respond(ack, { ok: true });
    });

    socket.on("media:state", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove() || !ipMiscLimiter.allow(addressOf(socket))) return;
      if (!isPlainObject(payload) || typeof payload.micOn !== "boolean" || typeof payload.camOn !== "boolean") {
        return;
      }
      const next = updateMedia(room, member.id, payload.micOn, payload.camOn);
      rooms.set(next);
      pushMembers(next);
    });

    socket.on("audio:select", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.misc.tryRemove() || !ipMiscLimiter.allow(addressOf(socket))) return;
      if (!isPlainObject(payload) || typeof payload.language !== "string") return;
      const language = payload.language.trim().slice(0, 16);
      if (!/^[A-Za-z0-9_-]+$/.test(language)) return;
      const next = selectAudioLanguage(room, language, now());
      if (next.version === room.version) return;
      commit(next);
      notice(next.roomId, `${member.name} switched the audio language`, "info");
    });

    const handleExtract = (
      kind: "audio" | "subtitle",
      payload: unknown,
      ack:
        | ((result: { ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }) => void)
        | undefined,
    ): void => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member || !room.videoUrl) {
        respond(ack, { ok: false, error: "Join a room with a video first." });
        return;
      }
      if (!buckets.get(socket)!.misc.tryRemove()) {
        respond(ack, { ok: false, error: "Slow down a little." });
        return;
      }
      if (!isPlainObject(payload) || !isFiniteNumber(payload.trackIndex)) {
        respond(ack, { ok: false, error: "Bad request." });
        return;
      }
      const trackIndex = Math.trunc(payload.trackIndex);
      const tracks = kind === "audio" ? room.embeddedAudio : room.embeddedSubtitles;
      if (!tracks.some((track) => track.index === trackIndex)) {
        respond(ack, { ok: false, error: "That track no longer exists." });
        return;
      }
      const roomId = room.roomId;
      const videoUrl = room.videoUrl;
      void (async () => {
        const exists = kind === "audio" ? audioExists : subtitleExists;
        const urlFor = kind === "audio" ? audioUrl : subtitleUrl;
        if (await exists(videoUrl, trackIndex)) {
          respond(ack, { ok: true, status: "ready", url: urlFor(roomId, trackIndex) });
          return;
        }
        const outcome = ensureTracks(
          videoUrl,
          room.embeddedAudio,
          room.embeddedSubtitles,
          durations.get(videoUrl) ?? room.duration,
        );
        const stored = progressByUrl.get(videoUrl);
        if (stored) {
          socket.emit("tracks:progress", {
            percent: stored.percent,
            etaSec: stored.etaSec,
            stalled: stored.stalled || undefined,
          });
        }
        if (outcome === "busy") {
          respond(ack, { ok: false, error: "The server is extracting other tracks. Try again shortly." });
          return;
        }
        respond(ack, { ok: true, status: "preparing" });
        if (outcome === "started") {
          notice(
            roomId,
            `Extracting audio and subtitles for ${member.name}… this can take a while`,
            "info",
          );
        }
      })();
    };

    socket.on("subtitle:extract", (payload, ack) => handleExtract("subtitle", payload, ack));
    socket.on("audio:extract", (payload, ack) => handleExtract("audio", payload, ack));

    socket.on("signal", (payload) => {
      const room = roomOf(socket);
      const member = memberOf(socket);
      if (!room || !member) return;
      if (!buckets.get(socket)!.signal.tryRemove() || !ipSignalLimiter.allow(addressOf(socket))) return;
      if (!isPlainObject(payload) || typeof payload.to !== "string") return;
      if (!isSignalKind(payload.kind) || !isValidSignalPayload(payload.payload)) return;
      if (!Object.hasOwn(room.members, payload.to)) return;
      const target = room.members[payload.to]!;
      if (!target || target.id === member.id) return;
      const targetSocket = io.sockets.sockets.get(target.socketId);
      if (!targetSocket) return;
      targetSocket.emit("signal", { from: member.id, kind: payload.kind, payload: payload.payload });
    });

    socket.on("disconnecting", () => {
      detach(socket);
    });
  });
}
