import { customAlphabet } from "nanoid";
import { LIMITS } from "../../shared/constants.ts";
import { createRoom, tick, type RoomCore } from "./syncEngine.ts";

const newRoomCode = customAlphabet("23456789abcdefghjkmnpqrstuvwxyz", 12);
const newEpoch = customAlphabet("0123456789abcdef", 16);

/** In-memory room store. One Node process owns all rooms. */
export class RoomManager {
  private readonly rooms = new Map<string, RoomCore>();

  constructor(
    private readonly maxRooms: number,
    private readonly now: () => number,
  ) {}

  create(): RoomCore | null {
    if (this.rooms.size >= this.maxRooms) return null;
    let id = newRoomCode();
    while (this.rooms.has(id)) id = newRoomCode();
    const room = createRoom(id, newEpoch(), this.now());
    this.rooms.set(id, room);
    return room;
  }

  get(roomId: string): RoomCore | undefined {
    return this.rooms.get(roomId);
  }

  all(): RoomCore[] {
    return [...this.rooms.values()];
  }

  set(room: RoomCore): void {
    this.rooms.set(room.roomId, room);
  }

  delete(roomId: string): void {
    this.rooms.delete(roomId);
  }

  get size(): number {
    return this.rooms.size;
  }

  stats(): { rooms: number; members: number } {
    let members = 0;
    for (const room of this.rooms.values()) members += Object.keys(room.members).length;
    return { rooms: this.rooms.size, members };
  }

  /**
   * Expire empty rooms and resolve seek barriers that have waited too long.
   * Returns rooms whose public state changed so the caller can broadcast.
   */
  sweep(): { changed: RoomCore[]; deleted: string[] } {
    const now = this.now();
    const changed: RoomCore[] = [];
    const deleted: string[] = [];
    for (const [id, room] of this.rooms) {
      if (
        Object.keys(room.members).length === 0 &&
        room.emptySince !== null &&
        now - room.emptySince > LIMITS.emptyRoomTtlMs
      ) {
        this.rooms.delete(id);
        deleted.push(id);
        continue;
      }
      const result = tick(room, now);
      if (result.changed) {
        this.rooms.set(id, result.room);
        changed.push(result.room);
      }
    }
    return { changed, deleted };
  }
}
