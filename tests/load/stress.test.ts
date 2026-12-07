import { describe, expect, it } from "vitest";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { createWatchApp } from "../../server/src/app.ts";
import type { AppConfig } from "../../server/src/config.ts";
import type { ClientToServerEvents, JoinAck, ServerToClientEvents } from "../../shared/protocol.ts";

type TestSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

function loadConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    allowedOrigins: [],
    turnUrls: [],
    turnSecret: null,
    turnUsername: null,
    turnPassword: null,
    turnTtlSeconds: 3600,
    stunUrls: [],
    maxRooms: 100,
    maxMembersPerRoom: 12,
    trustProxy: false,
    allowPrivateMedia: false,
    prepareTracksOnLoad: false,
    clientDist: null,
    production: false,
    ...overrides,
  };
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Override locally for a longer soak: STRESS_SECONDS=120 npm test */
const STRESS_SECONDS = Number(process.env.STRESS_SECONDS ?? 3);

describe("stress", () => {
  it("keeps 24 clients across 4 rooms responsive under sustained events", async () => {
    const app = createWatchApp(loadConfig());
    await new Promise<void>((resolve) => app.httpServer.listen(0, "127.0.0.1", resolve));
    const address = app.httpServer.address();
    const url = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
    const sockets: TestSocket[] = [];

    try {
      const connectOne = (): Promise<TestSocket> => {
        const socket: TestSocket = connect(url, { transports: ["websocket"], forceNew: true, reconnection: false });
        sockets.push(socket);
        return new Promise((resolve, reject) => {
          socket.on("connect", () => resolve(socket));
          socket.on("connect_error", reject);
        });
      };

      const joiners = await Promise.all(Array.from({ length: 24 }, () => connectOne()));
      const roomIds: string[] = [];
      const hosts: TestSocket[] = [];
      for (let roomIndex = 0; roomIndex < 4; roomIndex += 1) {
        const host = joiners[roomIndex * 6]!;
        const created = await new Promise<JoinAck>((resolve) =>
          host.emit("room:create", { name: `Host${roomIndex}` }, resolve),
        );
        expect(created.ok).toBe(true);
        roomIds.push(created.roomId!);
        hosts.push(host);
        for (let seat = 1; seat < 6; seat += 1) {
          const guest = joiners[roomIndex * 6 + seat]!;
          const joined = await new Promise<JoinAck>((resolve) =>
            guest.emit("room:join", { roomId: created.roomId!, clientId: `stress-${roomIndex}-${seat}`, name: `Guest${seat}` }, resolve),
          );
          expect(joined.ok).toBe(true);
        }
      }

      for (const host of hosts) {
        const loaded = await new Promise<{ ok: boolean }>((resolve) =>
          host.emit("video:set", { url: "https://cdn.example.com/stress.mp4", version: 0 }, resolve),
        );
        expect(loaded.ok).toBe(true);
      }

      const started = Date.now();
      const chatResults: boolean[] = [];
      while (Date.now() - started < STRESS_SECONDS * 1000) {
        await Promise.all(
          joiners.map(async (socket, index) => {
            const ack = await new Promise<{ ok: boolean }>((resolve) =>
              socket.emit("chat:send", { text: `tick ${index}` }, resolve),
            );
            chatResults.push(ack.ok);
            if (index % 6 === 0) socket.emit("buffer:start");
            if (index % 6 === 1) socket.emit("buffer:ready");
          }),
        );
        await sleep(400);
      }

      expect(chatResults.length).toBeGreaterThan(100);
      expect(chatResults.filter(Boolean).length / chatResults.length).toBeGreaterThan(0.9);

      const health = await fetch(`${url}/health`);
      const body = (await health.json()) as { ok: boolean; rooms: number; members: number };
      expect(body.ok).toBe(true);
      expect(body.rooms).toBe(4);
      expect(body.members).toBe(24);
      expect(process.memoryUsage().heapUsed).toBeLessThan(512 * 1024 * 1024);
    } finally {
      for (const socket of sockets) socket.disconnect();
      await app.close();
    }
  }, 60_000);
});
