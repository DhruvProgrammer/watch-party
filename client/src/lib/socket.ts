import { io, type Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "../../../shared/protocol.ts";

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

/** Same-origin connection; Vite proxies /socket.io to the Node server in dev. */
export function createSocket(): AppSocket {
  return io({ autoConnect: false, reconnection: true, reconnectionDelayMax: 5000 });
}
