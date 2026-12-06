export { formatTime, parseRoomInput } from "../../../shared/text.ts";

export function roomLink(roomId: string): string {
  return `${window.location.origin}/r/${roomId}`;
}
