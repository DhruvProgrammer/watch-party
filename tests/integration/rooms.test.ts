import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { io as connect, type Socket as ClientSocket } from "socket.io-client";
import { createWatchApp, type WatchApp } from "../../server/src/app.ts";
import type { AppConfig } from "../../server/src/config.ts";
import type {
  ChatMessage,
  ClientToServerEvents,
  ControlAck,
  JoinAck,
  MemberInfo,
  Notice,
  RoomState,
  ServerToClientEvents,
  SignalMessage,
} from "../../shared/protocol.ts";

type TestSocket = ClientSocket<ServerToClientEvents, ClientToServerEvents>;

function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    port: 0,
    allowedOrigins: [],
    turnUrls: [],
    turnSecret: null,
    turnUsername: null,
    turnPassword: null,
    turnTtlSeconds: 3600,
    stunUrls: ["stun:stun.example.com:3478"],
    maxRooms: 50,
    maxMembersPerRoom: 6,
    trustProxy: false,
    allowPrivateMedia: false,
    prepareTracksOnLoad: false,
    clientDist: null,
    production: false,
    ...overrides,
  };
}

const randomId = (): string => `client-${Math.random().toString(36).slice(2, 12)}`;

let app: WatchApp | undefined;
let baseUrl = "";
let sockets: TestSocket[] = [];

async function boot(overrides: Partial<AppConfig> = {}): Promise<void> {
  if (app) await app.close();
  app = createWatchApp(testConfig(overrides));
  await new Promise<void>((resolve) => {
    app!.httpServer.listen(0, "127.0.0.1", resolve);
  });
  const address = app.httpServer.address();
  baseUrl = `http://127.0.0.1:${typeof address === "object" && address ? address.port : 0}`;
}

beforeEach(async () => {
  sockets = [];
  await boot();
});

afterEach(async () => {
  for (const socket of sockets) socket.disconnect();
  sockets = [];
  await app?.close();
  app = undefined;
});

function connectClient(): Promise<TestSocket> {
  const socket: TestSocket = connect(baseUrl, {
    transports: ["websocket"],
    forceNew: true,
    reconnection: false,
  });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    socket.on("connect", () => resolve(socket));
    socket.on("connect_error", reject);
  });
}

function createRoom(socket: TestSocket, name: string, clientId = randomId()): Promise<JoinAck> {
  return new Promise((resolve) => socket.emit("room:create", { name, clientId }, resolve));
}

function joinRoom(
  socket: TestSocket,
  roomId: string,
  name: string,
  clientId = randomId(),
): Promise<JoinAck> {
  return new Promise((resolve) => socket.emit("room:join", { roomId, clientId, name }, resolve));
}

function control(
  socket: TestSocket,
  payload: { action: "play" | "pause" | "seek"; position?: number; version: number },
): Promise<ControlAck> {
  return new Promise((resolve) => socket.emit("control", payload, resolve));
}

function setVideo(socket: TestSocket, url: string, version: number): Promise<ControlAck> {
  return new Promise((resolve) => socket.emit("video:set", { url, version }, resolve));
}

function sendChat(socket: TestSocket, text: string): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => socket.emit("chat:send", { text }, resolve));
}

function waitForState(
  socket: TestSocket,
  predicate: (state: RoomState) => boolean = () => true,
): Promise<[RoomState, number]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("room:state", handler);
      reject(new Error("timed out waiting for room state"));
    }, 5000);
    const handler = (state: RoomState, serverTime: number): void => {
      if (!predicate(state)) return;
      clearTimeout(timer);
      socket.off("room:state", handler);
      resolve([state, serverTime]);
    };
    socket.on("room:state", handler);
  });
}

function waitForMembers(
  socket: TestSocket,
  predicate: (members: MemberInfo[]) => boolean = () => true,
): Promise<MemberInfo[]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off("room:members", handler);
      reject(new Error("timed out waiting for members"));
    }, 5000);
    const handler = (members: MemberInfo[]): void => {
      if (!predicate(members)) return;
      clearTimeout(timer);
      socket.off("room:members", handler);
      resolve(members);
    };
    socket.on("room:members", handler);
  });
}

function waitForChat(socket: TestSocket): Promise<ChatMessage> {
  return new Promise((resolve) => socket.once("room:chat", resolve));
}

function waitForSignal(socket: TestSocket): Promise<SignalMessage> {
  return new Promise((resolve) => socket.once("signal", resolve));
}

function waitForNotice(socket: TestSocket): Promise<Notice> {
  return new Promise((resolve) => socket.once("room:notice", resolve));
}

async function makeRoom(): Promise<{
  alice: TestSocket;
  bob: TestSocket;
  roomId: string;
  aliceClientId: string;
  bobClientId: string;
  aliceMemberId: string;
  bobMemberId: string;
}> {
  const alice = await connectClient();
  const aliceClientId = randomId();
  const created = await createRoom(alice, "Alice", aliceClientId);
  expect(created.ok).toBe(true);
  const bob = await connectClient();
  const bobClientId = randomId();
  const joined = await joinRoom(bob, created.roomId!, "Bob", bobClientId);
  expect(joined.ok).toBe(true);
  return {
    alice,
    bob,
    roomId: created.roomId!,
    aliceClientId,
    bobClientId,
    aliceMemberId: created.memberId!,
    bobMemberId: joined.memberId!,
  };
}

describe("rooms and membership", () => {
  it("creates a room and hands late joiners the current snapshot", async () => {
    const { alice, roomId } = await makeRoom();
    const carol = await connectClient();
    const joined = await joinRoom(carol, roomId, "Carol");
    expect(joined.ok).toBe(true);
    expect(joined.state?.roomId).toBe(roomId);
    expect(joined.state?.epoch).toBeTruthy();
    expect(joined.members?.map((m) => m.name).sort()).toEqual(["Alice", "Bob", "Carol"]);
    expect(typeof joined.serverTime).toBe("number");
    expect(joined.state?.version).toBe(0);
    expect(alice.connected).toBe(true);
  });

  it("rejects unknown rooms and malformed names cleanly", async () => {
    const socket = await connectClient();
    const missing = await joinRoom(socket, "doesnotexist", "X");
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("ROOM_NOT_FOUND");

    const created = await createRoom(socket, "   ");
    expect(created.ok).toBe(false);
    expect(created.code).toBe("BAD_NAME");
  });

  it("refuses joins when the room is full", async () => {
    await boot({ maxMembersPerRoom: 2 });
    const a = await connectClient();
    const created = await createRoom(a, "A");
    const b = await connectClient();
    expect((await joinRoom(b, created.roomId!, "B")).ok).toBe(true);
    const c = await connectClient();
    const refused = await joinRoom(c, created.roomId!, "C");
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("ROOM_FULL");
  });

  it("keeps one member when the same clientId reconnects", async () => {
    const { bob, roomId, bobClientId } = await makeRoom();
    bob.disconnect();
    const bobAgain = await connectClient();
    const rejoined = await joinRoom(bobAgain, roomId, "Bob", bobClientId);
    expect(rejoined.ok).toBe(true);
    expect(rejoined.members).toHaveLength(2);
    const fresh = await joinRoom(await connectClient(), roomId, "Carol");
    expect(fresh.members?.filter((m) => m.name === "Bob")).toHaveLength(1);
  });

  it("disconnects the older tab when the same identity joins twice", async () => {
    const { bob, roomId, bobClientId } = await makeRoom();
    const disconnected = new Promise<string>((resolve) => bob.once("disconnect", (reason) => resolve(reason)));
    const secondTab = await connectClient();
    const joined = await joinRoom(secondTab, roomId, "Bob", bobClientId);
    expect(joined.ok).toBe(true);
    expect(await disconnected).toBe("io server disconnect");
    const viewer = await joinRoom(await connectClient(), roomId, "Carol");
    expect(viewer.members?.filter((m) => m.name === "Bob")).toHaveLength(1);
  });
});

describe("playback sync", () => {
  it("broadcasts state with a shared version and clock", async () => {
    const { alice, bob, roomId } = await makeRoom();
    const aliceState = waitForState(alice, (s) => s.videoUrl !== null);
    const bobState = waitForState(bob, (s) => s.videoUrl !== null);
    const loaded = await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    expect(loaded.ok).toBe(true);
    const [stateA, timeA] = await aliceState;
    const [stateB] = await bobState;
    expect(stateA.version).toBe(stateB.version);
    expect(stateA.videoUrl).toBe("https://cdn.example.com/movie.mp4");
    expect(timeA).toBeGreaterThan(0);
    expect(stateA.roomId).toBe(roomId);
  });

  it("pauses everyone with the same version and position", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    const played = await control(alice, { action: "play", version: 1 });
    expect(played.ok).toBe(true);
    const nextA = waitForState(alice, (s) => s.status === "paused");
    const nextB = waitForState(bob, (s) => s.status === "paused");
    const paused = await control(bob, { action: "pause", version: played.state!.version });
    expect(paused.ok).toBe(true);
    const [stateA] = await nextA;
    const [stateB] = await nextB;
    expect(stateA.version).toBe(stateB.version);
    expect(stateA.position).toBeCloseTo(stateB.position);
    expect(stateA.pausedBy).toBe("Bob");
  });

  it("rejects a stale control and returns the authoritative state", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    await control(alice, { action: "play", version: 1 });
    const stale = await control(bob, { action: "pause", version: 1 });
    expect(stale.ok).toBe(false);
    expect(stale.code).toBe("STALE_VERSION");
    expect(stale.state?.status).toBe("playing");
  });

  it("serializes two controls sent with the same version", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    const [first, second] = await Promise.all([
      control(alice, { action: "play", version: 1 }),
      control(bob, { action: "pause", version: 1 }),
    ]);
    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
    const loser = first.ok ? second : first;
    expect(loser.code).toBe("STALE_VERSION");
  });

  it("pauses the room while a member buffers and resumes at a future anchor", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    await control(alice, { action: "play", version: 1 });

    const pausedState = waitForState(alice, (s) => s.buffering.length === 1);
    bob.emit("buffer:start");
    const [paused, serverTime] = await pausedState;
    expect(paused.status).toBe("paused");
    expect(paused.pauseReason).toBe("buffering");
    expect(paused.buffering[0]?.name).toBe("Bob");

    const resumedState = waitForState(alice, (s) => s.status === "playing" && s.resumeAt !== null);
    bob.emit("buffer:ready");
    const [resumed] = await resumedState;
    expect(resumed.anchorTime).toBeGreaterThan(serverTime);
    expect(resumed.resumeAt).toBe(resumed.anchorTime);
  });

  it("unfreezes when a buffering member disconnects", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    await control(alice, { action: "play", version: 1 });
    const paused = waitForState(alice, (s) => s.buffering.length === 1);
    bob.emit("buffer:start");
    await paused;
    const resumed = waitForState(alice, (s) => s.status === "playing" && s.buffering.length === 0);
    bob.disconnect();
    const [state] = await resumed;
    expect(state.pendingResume).toBe(false);
  });

  it("runs a seek barrier until every ready member reports back", async () => {
    const { alice, bob } = await makeRoom();
    await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    alice.emit("video:loaded", { duration: 7200 });
    bob.emit("video:loaded", { duration: 7200 });
    const played = await control(alice, { action: "play", version: 1 });
    expect(played.ok).toBe(true);

    const barrierState = waitForState(alice, (s) => s.barrier !== null);
    const seeked = await control(alice, { action: "seek", position: 120, version: played.state!.version });
    expect(seeked.ok).toBe(true);
    const [state] = await barrierState;
    expect(state.position).toBe(120);
    expect(state.barrier?.waitingFor.sort()).toEqual(["Alice", "Bob"]);

    const readyA = waitForState(alice, (s) => s.barrier?.waitingFor.length === 1);
    alice.emit("barrier:ready", { barrierId: state.barrier!.id });
    await readyA;
    const finished = waitForState(alice, (s) => s.barrier === null && s.status === "playing");
    bob.emit("barrier:ready", { barrierId: state.barrier!.id });
    await finished;
  });
});

describe("chat, media and signaling", () => {
  it("relays chat and gives history to late joiners", async () => {
    const { alice, bob, roomId } = await makeRoom();
    const incoming = waitForChat(bob);
    const sent = await sendChat(alice, "popcorn ready?");
    expect(sent.ok).toBe(true);
    const message = await incoming;
    expect(message.authorName).toBe("Alice");
    expect(message.text).toBe("popcorn ready?");
    const late = await joinRoom(await connectClient(), roomId, "Carol");
    expect(late.chat?.map((m) => m.text)).toContain("popcorn ready?");
  });

  it("rate limits a chat flood", async () => {
    const { alice } = await makeRoom();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => sendChat(alice, `msg ${i}`)));
    expect(results.some((r) => !r.ok)).toBe(true);
    expect(results.some((r) => r.ok)).toBe(true);
  });

  it("streams extraction progress and clears it when tracks are ready", async () => {
    await boot({ allowPrivateMedia: true });
    const file = readFileSync(new URL("../../e2e/fixtures/sample-multi.webm", import.meta.url));
    const fixture: Server = createServer((req, res) => {
      const range = req.headers.range;
      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        const start = match?.[1] ? Number(match[1]) : 0;
        const end = match?.[2] ? Number(match[2]) : file.length - 1;
        res.writeHead(206, {
          "Content-Type": "video/webm",
          "Content-Range": `bytes ${start}-${end}/${file.length}`,
          "Accept-Ranges": "bytes",
          "Content-Length": end - start + 1,
        });
        res.end(file.subarray(start, end + 1));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "video/webm",
        "Accept-Ranges": "bytes",
        "Content-Length": file.length,
      });
      res.end(file);
    });
    await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
    try {
      const address = fixture.address();
      const port = typeof address === "object" && address ? address.port : 0;
      const socket = await connectClient();
      const created = await createRoom(socket, "Alice");
      const loaded = await setVideo(socket, `http://127.0.0.1:${port}/sample-multi.webm`, 0);
      expect(loaded.ok).toBe(true);
      await waitForState(socket, (state) => state.embeddedAudio.length > 1);

      const progress: Array<{ percent: number; etaSec: number | null; stalled?: boolean }> = [];
      socket.on("tracks:progress", (payload) => progress.push(payload));
      const ready = new Promise<void>((resolve) => socket.once("audio:ready", () => resolve()));
      const ack = await new Promise<{ ok: boolean; status?: string }>((resolve) =>
        socket.emit("audio:extract", { trackIndex: 0 }, resolve),
      );
      expect(ack.ok).toBe(true);
      await ready;

      expect(progress.length).toBeGreaterThan(0);
      expect(progress.some((entry) => entry.percent > 0 && entry.percent < 100)).toBe(true);
      expect(progress[progress.length - 1]?.percent).toBe(100);
    } finally {
      await new Promise<void>((resolve) => fixture.close(() => resolve()));
    }
  });

  it("syncs the audio language choice to the room and late joiners", async () => {
    const { alice, bob, roomId } = await makeRoom();
    const selected = waitForState(bob, (state) => state.audioLanguage === "hin");
    alice.emit("audio:select", { language: "hin" });
    const [state] = await selected;
    expect(state.audioLanguage).toBe("hin");
    const late = await joinRoom(await connectClient(), roomId, "Late");
    expect(late.state?.audioLanguage).toBe("hin");
  });

  it("broadcasts mic and camera badges", async () => {
    const { alice, bob } = await makeRoom();
    const update = waitForMembers(bob, (members) => members.some((m) => m.micOn));
    alice.emit("media:state", { micOn: true, camOn: false });
    const members = await update;
    expect(members.find((m) => m.name === "Alice")?.micOn).toBe(true);
  });

  it("relays WebRTC signaling only to a member of the same room", async () => {
    const { alice, bob, aliceMemberId, bobMemberId } = await makeRoom();
    const signal = waitForSignal(bob);
    alice.emit("signal", { to: bobMemberId, kind: "offer", payload: { sdp: "v=0" } });
    const received = await signal;
    expect(received.from).toBe(aliceMemberId);
    expect(received.kind).toBe("offer");

    const outsider = await connectClient();
    const outsiderSignal = waitForSignal(outsider);
    alice.emit("signal", { to: outsider.id, kind: "offer", payload: { sdp: "nope" } });
    const result = await Promise.race([
      outsiderSignal.then(() => "leaked"),
      new Promise<string>((resolve) => setTimeout(() => resolve("blocked"), 300)),
    ]);
    expect(result).toBe("blocked");
  });
});

describe("hardening", () => {
  it("rejects javascript: video links and keeps the room intact", async () => {
    const { alice } = await makeRoom();
    const rejected = await setVideo(alice, "javascript:alert(1)", 0);
    expect(rejected.ok).toBe(false);
    const ok = await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    expect(ok.ok).toBe(true);
  });

  it("survives malformed payloads and still serves valid events", async () => {
    const { alice } = await makeRoom();
    alice.emit("control", null as never);
    alice.emit("chat:send", { text: 42 } as never);
    alice.emit("signal", { to: "nobody", kind: "wat", payload: {} } as never);
    alice.emit("video:set", { url: 42, version: "x" } as never);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const loaded = await setVideo(alice, "https://cdn.example.com/movie.mp4", 0);
    expect(loaded.ok).toBe(true);
  });

  it("serves health and ephemeral TURN credentials", async () => {
    await boot({ turnSecret: "s3cret", turnUrls: ["turn:turn.example.com:3478"] });
    const health = await fetch(`${baseUrl}/health`);
    expect(health.status).toBe(200);
    const body = (await health.json()) as { ok: boolean };
    expect(body.ok).toBe(true);

    const turn = await fetch(`${baseUrl}/api/turn`);
    const json = (await turn.json()) as {
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    };
    expect(json.iceServers).toHaveLength(2);
    expect(json.iceServers[0]!.urls).toEqual(["stun:stun.example.com:3478"]);
    expect(json.iceServers[1]!.username).toMatch(/^\d+:[0-9a-f]{12}$/);
    expect(json.iceServers[1]!.credential).toBeTruthy();
  });

  it("rejects an oversized signal and still relays a normal one", async () => {
    const { alice, bob, bobMemberId } = await makeRoom();
    const received = waitForSignal(bob);
    alice.emit("signal", {
      to: bobMemberId,
      kind: "offer",
      payload: { sdp: "x".repeat(70 * 1024) },
    });
    alice.emit("signal", { to: bobMemberId, kind: "offer", payload: { sdp: "v=0" } });
    const message = await received;
    expect((message.payload as { sdp: string }).sdp).toBe("v=0");
  });

  it("enforces the room cap", async () => {
    await boot({ maxRooms: 2 });
    const first = await connectClient();
    const second = await connectClient();
    const third = await connectClient();
    expect((await createRoom(first, "One")).ok).toBe(true);
    expect((await createRoom(second, "Two")).ok).toBe(true);
    const refused = await createRoom(third, "Three");
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("SERVER_FULL");
  });

  it("serves static TURN credentials when configured", async () => {
    await boot({
      turnUrls: ["turn:managed.example.com:3478"],
      turnUsername: "managed-user",
      turnPassword: "managed-pass",
    });
    const response = await fetch(`${baseUrl}/api/turn`);
    const json = (await response.json()) as {
      iceServers: Array<{ urls: string | string[]; username?: string; credential?: string }>;
    };
    expect(json.iceServers[1]).toMatchObject({
      urls: ["turn:managed.example.com:3478"],
      username: "managed-user",
      credential: "managed-pass",
    });
  });

  it("answers clock pings with the server clock", async () => {
    const socket = await connectClient();
    const t0 = Date.now();
    const pong = new Promise<[number, number]>((resolve) => socket.once("clock:pong", (sent, serverTime) => resolve([sent, serverTime])));
    socket.emit("clock:ping", t0);
    const [sent, serverTime] = await pong;
    expect(sent).toBe(t0);
    expect(Math.abs(serverTime - Date.now())).toBeLessThan(2000);
  });
});
