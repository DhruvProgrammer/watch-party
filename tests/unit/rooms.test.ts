import { describe, expect, it } from "vitest";
import { LIMITS } from "../../shared/constants.ts";
import { RoomManager } from "../../server/src/rooms.ts";
import { addMember, removeMember, type Member } from "../../server/src/syncEngine.ts";

function member(id: string, now: number): Member {
  return {
    id,
    clientId: `client-${id}`,
    socketId: `socket-${id}`,
    name: id,
    color: "#fff",
    joinedAt: now,
    micOn: false,
    camOn: false,
    videoReady: false,
  };
}

describe("RoomManager", () => {
  it("creates unique, URL-safe room codes and enforces the cap", () => {
    const rooms = new RoomManager(2, () => 1000);
    const first = rooms.create();
    const second = rooms.create();
    expect(first?.roomId).toMatch(/^[a-z0-9]{12}$/);
    expect(second?.roomId).not.toBe(first?.roomId);
    expect(rooms.create()).toBeNull();
    expect(rooms.size).toBe(2);
  });

  it("keeps empty rooms for the TTL and then deletes them", () => {
    let now = 1000;
    const rooms = new RoomManager(5, () => now);
    const room = rooms.create()!;
    rooms.set(addMember(room, member("a", now), now).room);
    rooms.set(removeMember(rooms.get(room.roomId)!, "a", now));

    now += LIMITS.emptyRoomTtlMs - 1;
    expect(rooms.sweep().deleted).toEqual([]);
    now += 2;
    expect(rooms.sweep().deleted).toEqual([room.roomId]);
    expect(rooms.get(room.roomId)).toBeUndefined();
  });

  it("aggregates stats", () => {
    let now = 0;
    const rooms = new RoomManager(5, () => now);
    const room = rooms.create()!;
    rooms.set(addMember(room, member("a", now), now).room);
    rooms.set(addMember(rooms.get(room.roomId)!, member("b", now), now).room);
    expect(rooms.stats()).toEqual({ rooms: 1, members: 2 });
  });
});
