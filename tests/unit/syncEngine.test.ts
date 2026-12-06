import { beforeEach, describe, expect, it } from "vitest";
import { SYNC } from "../../shared/constants.ts";
import {
  addMember,
  applyControl,
  barrierReady,
  createRoom,
  expected,
  finishBuffering,
  markVideoLoaded,
  publicState,
  removeMember,
  selectAudioLanguage,
  setVideo,
  skipBuffering,
  startBuffering,
  tick,
  type Member,
  type RoomCore,
} from "../../server/src/syncEngine.ts";

const VIDEO = "https://cdn.example.com/movie.mp4";

function makeMember(id: string, name: string, joinedAt: number): Member {
  return {
    id,
    clientId: `client-${id}`,
    socketId: `socket-${id}`,
    name,
    color: "#fff",
    joinedAt,
    micOn: false,
    camOn: false,
    videoReady: false,
  };
}

describe("sync engine", () => {
  let now: number;
  let room: RoomCore;

  const add = (id: string, name: string): void => {
    room = addMember(room, makeMember(id, name, now), now).room;
  };
  const loadVideo = (): void => {
    room = setVideo(room, VIDEO, "Alice", room.version, now).room;
  };
  const control = (id: string, action: "play" | "pause" | "seek", position?: number) => {
    const result = applyControl(room, room.members[id]!, action, position, room.version, now);
    room = result.room;
    return result;
  };
  const ready = (id: string): void => {
    room = markVideoLoaded(room, id, 7200, now);
  };

  beforeEach(() => {
    now = 1_000_000;
    room = createRoom("room-abcdefgh", "epoch-1", now);
    add("alice", "Alice");
    add("bob", "Bob");
    add("carol", "Carol");
  });

  it("creates an idle room with a host and a stable epoch", () => {
    expect(room.status).toBe("idle");
    expect(room.hostId).toBe("alice");
    expect(room.epoch).toBe("epoch-1");
    expect(room.version).toBe(0);
  });

  it("plays, advances, and pauses at the expected position", () => {
    loadVideo();
    control("alice", "play");
    expect(room.status).toBe("playing");
    now += 5000;
    expect(expected(room, now)).toBeCloseTo(5);
    control("bob", "pause");
    expect(room.status).toBe("paused");
    expect(room.position).toBeCloseTo(5);
    now += 5000;
    expect(expected(room, now)).toBeCloseTo(5);
  });

  it("rejects stale controls without mutating the room", () => {
    loadVideo();
    const staleVersion = room.version;
    control("alice", "play");
    const result = applyControl(room, room.members.bob!, "pause", undefined, staleVersion, now);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("STALE_VERSION");
    expect(room.status).toBe("playing");
  });

  it("rejects controls before a video is loaded", () => {
    const result = applyControl(room, room.members.alice!, "play", undefined, 0, now);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("NO_VIDEO");
  });

  it("pauses everyone while one member buffers, then resumes on a future anchor", () => {
    loadVideo();
    control("alice", "play");
    now += 2000;
    room = startBuffering(room, "bob", now);
    expect(room.status).toBe("paused");
    expect(room.pauseReason).toBe("buffering");
    expect(room.position).toBeCloseTo(2);
    expect(room.pendingResume).toBe(true);

    now += 1000;
    room = finishBuffering(room, "bob", now);
    expect(room.status).toBe("playing");
    expect(room.anchorTime).toBe(now + SYNC.resumeLeadMs);
    expect(expected(room, now)).toBeCloseTo(2);
    expect(expected(room, now + SYNC.resumeLeadMs + 1000)).toBeCloseTo(3);
  });

  it("does not auto-resume after a manual pause during buffering", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    control("alice", "pause");
    expect(room.pauseReason).toBe("manual");
    room = finishBuffering(room, "bob", now);
    expect(room.status).toBe("paused");
    expect(room.pendingResume).toBe(false);
  });

  it("keeps the room paused when play is pressed while someone is still buffering", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    control("alice", "play");
    expect(room.status).toBe("paused");
    expect(room.pendingResume).toBe(true);
    room = finishBuffering(room, "bob", now);
    expect(room.status).toBe("playing");
  });

  it("unfreezes when the buffering member disconnects", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    now += 500;
    room = removeMember(room, "bob", now);
    expect(room.buffering).toEqual({});
    expect(room.status).toBe("playing");
  });

  it("does not treat a buffer report while manually paused as resume intent", () => {
    loadVideo();
    control("alice", "pause");
    room = startBuffering(room, "bob", now);
    room = finishBuffering(room, "bob", now);
    expect(room.status).toBe("paused");
    expect(room.pendingResume).toBe(false);
  });

  it("seeks everyone and waits for ready members before resuming", () => {
    loadVideo();
    ready("alice");
    ready("bob");
    control("alice", "play");
    now += 3000;
    control("bob", "seek", 100);
    expect(room.status).toBe("paused");
    expect(room.pauseReason).toBe("seek");
    expect(room.position).toBe(100);
    expect(room.barrier).not.toBeNull();
    const barrierId = room.barrier!.id;
    expect(Object.keys(room.barrier!.waiting).sort()).toEqual(["alice", "bob"]);

    now += 200;
    room = barrierReady(room, "alice", barrierId, now);
    expect(room.status).toBe("paused");
    // The barrier id must survive version bumps from other ready events.
    expect(room.barrier!.id).toBe(barrierId);

    room = barrierReady(room, "bob", barrierId, now);
    expect(room.barrier).toBeNull();
    expect(room.status).toBe("playing");
    expect(room.anchorTime).toBe(now + SYNC.resumeLeadMs);
  });

  it("ignores a ready event from an older seek barrier", () => {
    loadVideo();
    ready("alice");
    ready("bob");
    control("alice", "play");
    control("alice", "seek", 10);
    const oldBarrier = room.barrier!.id;
    room = barrierReady(room, "alice", oldBarrier, now);
    room = barrierReady(room, "bob", oldBarrier, now);
    control("alice", "seek", 20);
    const newBarrier = room.barrier!.id;
    expect(newBarrier).not.toBe(oldBarrier);
    const before = room.version;
    room = barrierReady(room, "alice", oldBarrier, now);
    expect(room.version).toBe(before);
    expect(room.barrier!.id).toBe(newBarrier);
  });

  it("does not resume after a seek that started while paused", () => {
    loadVideo();
    ready("alice");
    room = barrierReady(room, "alice", room.barrier?.id ?? 0, now);
    control("alice", "pause");
    control("alice", "seek", 30);
    const barrierId = room.barrier?.id;
    if (barrierId !== undefined) room = barrierReady(room, "alice", barrierId, now);
    expect(room.status).toBe("paused");
  });

  it("times out a barrier that nobody can satisfy", () => {
    loadVideo();
    ready("alice");
    control("alice", "play");
    control("alice", "seek", 50);
    expect(room.barrier).not.toBeNull();
    now += SYNC.barrierTimeoutMs + 1;
    const result = tick(room, now);
    expect(result.changed).toBe(true);
    expect(result.room.barrier).toBeNull();
    expect(result.room.status).toBe("playing");
  });

  it("late joiners do not block an in-flight barrier", () => {
    loadVideo();
    ready("alice");
    ready("bob");
    control("alice", "play");
    control("alice", "seek", 50);
    add("dave", "Dave");
    room = markVideoLoaded(room, "dave", 7200, now);
    expect(Object.keys(room.barrier!.waiting).sort()).toEqual(["alice", "bob"]);
  });

  it("only allows skipping a member who has been stuck long enough", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    const tooSoon = skipBuffering(room, "bob", now + SYNC.skipAllowedAfterMs - 1);
    expect(tooSoon.ok).toBe(false);
    now += SYNC.skipAllowedAfterMs + 1;
    const result = skipBuffering(room, "bob", now);
    expect(result.ok).toBe(true);
    expect(result.room.status).toBe("playing");
  });

  it("clears buffering, barrier and position when a new video is loaded", () => {
    loadVideo();
    ready("alice");
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    const result = setVideo(room, "https://cdn.example.com/other.mp4", "Alice", room.version, now);
    expect(result.ok).toBe(true);
    expect(result.room.status).toBe("paused");
    expect(result.room.position).toBe(0);
    expect(result.room.buffering).toEqual({});
    expect(result.room.barrier).toBeNull();
    expect(result.room.pendingResume).toBe(false);
  });

  it("rejects a video change with a stale version", () => {
    loadVideo();
    control("alice", "play");
    const result = setVideo(room, "https://cdn.example.com/x.mp4", "Alice", 0, now);
    expect(result.ok).toBe(false);
    expect(result.code).toBe("STALE_VERSION");
  });

  it("transfers host to the oldest remaining member", () => {
    now += 1;
    add("dave", "Dave");
    room = removeMember(room, "alice", now);
    expect(room.hostId).toBe("bob");
  });

  it("clears pending resume when the room empties", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    room = removeMember(room, "alice", now);
    room = removeMember(room, "bob", now);
    room = removeMember(room, "carol", now);
    expect(room.pendingResume).toBe(false);
  });

  it("syncs the chosen audio language", () => {
    const before = room.version;
    room = selectAudioLanguage(room, "hin", now);
    expect(room.audioLanguage).toBe("hin");
    expect(room.version).toBe(before + 1);
    expect(publicState(room, now).audioLanguage).toBe("hin");
    const same = selectAudioLanguage(room, "hin", now);
    expect(same.version).toBe(room.version);
  });

  it("exposes buffering names and resume countdown in the public state", () => {
    loadVideo();
    control("alice", "play");
    room = startBuffering(room, "bob", now);
    room = finishBuffering(room, "bob", now);
    const state = publicState(room, now);
    expect(state.resumeAt).toBe(now + SYNC.resumeLeadMs);
    expect(state.buffering).toEqual([]);
    now += SYNC.resumeLeadMs + 10;
    expect(publicState(room, now).resumeAt).toBeNull();
  });
});
