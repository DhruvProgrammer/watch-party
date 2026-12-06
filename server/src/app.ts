import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import express, { type Express } from "express";
import { Server as SocketServer } from "socket.io";
import type { ClientToServerEvents, InterServerEvents, ServerToClientEvents, SocketData, TurnCredentials } from "../../shared/protocol.ts";
import { nowMs } from "./clock.ts";
import { loadConfig, type AppConfig } from "./config.ts";
import { RoomManager } from "./rooms.ts";
import { KeyedRateLimiter } from "./rateLimit.ts";
import { registerSocketHandlers, type WatchServer } from "./socketHandlers.ts";
import { subtitleFile, audioFile, sweepTrackCache } from "./subtitles.ts";
import { createTurnCredentials } from "./turnCredentials.ts";
import { publicMembers, publicState } from "./syncEngine.ts";
import { validateRoomId } from "./validate.ts";

export interface WatchApp {
  app: Express;
  httpServer: HttpServer;
  io: WatchServer;
  rooms: RoomManager;
  config: AppConfig;
  close: () => Promise<void>;
}

function securityHeaders(config: AppConfig) {
  return (req: express.Request, res: express.Response, next: express.NextFunction): void => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader(
      "Permissions-Policy",
      "camera=(self), microphone=(self), fullscreen=(self), display-capture=(self), geolocation=()",
    );
    res.setHeader(
      "Content-Security-Policy",
      [
        "default-src 'self'",
        "script-src 'self'",
        "style-src 'self' 'unsafe-inline'",
        "img-src 'self' data: blob:",
        "media-src https: http: blob: data:",
        "worker-src 'self' blob:",
        // HLS playlists and segments are fetched over XHR from arbitrary DDL hosts.
        "connect-src 'self' ws: wss: https: http:",
        "font-src 'self'",
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
    if (config.production) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  };
}

export function createWatchApp(config: AppConfig = loadConfig()): WatchApp {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy ? 1 : false);
  app.use(securityHeaders(config));

  const rooms = new RoomManager(config.maxRooms, nowMs);
  const turnLimiter = new KeyedRateLimiter(10, 0.2);
  const httpServer = createHttpServer(app);
  const io: WatchServer = new SocketServer<
    ClientToServerEvents,
    ServerToClientEvents,
    InterServerEvents,
    SocketData
  >(httpServer, {
    serveClient: false,
    maxHttpBufferSize: 100 * 1024,
    pingInterval: 20_000,
    pingTimeout: 20_000,
    ...(config.allowedOrigins.length > 0
      ? { cors: { origin: config.allowedOrigins, methods: ["GET", "POST"] } }
      : {}),
    // CORS options only cover polling; validate the Origin on WebSocket upgrades too.
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      const host = req.headers.host;
      let allowed: boolean;
      if (!origin) {
        allowed = true; // non-browser clients have no Origin
      } else if (config.allowedOrigins.length > 0) {
        allowed = config.allowedOrigins.includes(origin);
      } else if (!config.production) {
        allowed = true;
      } else {
        // No explicit allowlist in production: enforce same-origin.
        allowed = Boolean(host && (origin === `https://${host}` || origin === `http://${host}`));
      }
      callback(null, allowed);
    },
  });

  registerSocketHandlers(io, rooms, config, nowMs);

  app.get("/health", (_req, res) => {
    const stats = rooms.stats();
    res.json({ ok: true, uptime: process.uptime(), rooms: stats.rooms, members: stats.members });
  });

  app.get("/api/turn", (req, res) => {
    if (!turnLimiter.allow(req.ip ?? "unknown")) {
      res.status(429).json({ error: "Too many TURN credential requests." });
      return;
    }
    const iceServers: TurnCredentials["iceServers"] = [{ urls: config.stunUrls }];
    if (config.turnUrls.length > 0 && config.turnUsername && config.turnPassword) {
      // Static credentials for any TURN provider (e.g. a managed service).
      iceServers.push({
        urls: config.turnUrls,
        username: config.turnUsername,
        credential: config.turnPassword,
      });
    } else if (config.turnSecret && config.turnUrls.length > 0) {
      // Distinct label per client address: better attribution and no shared credential.
      const label = createHash("sha256")
        .update(`${req.ip ?? "unknown"}:${config.turnSecret}`)
        .digest("hex")
        .slice(0, 12);
      const turn = createTurnCredentials(
        config.turnSecret,
        config.turnUrls,
        config.turnTtlSeconds,
        Math.floor(nowMs() / 1000),
        label,
      );
      iceServers.push(...turn.iceServers);
    }
    res.setHeader("Cache-Control", "no-store");
    res.json({ iceServers, ttlSeconds: config.turnTtlSeconds } satisfies TurnCredentials);
  });

  app.get("/api/subtitles/:roomId/:file", (req, res) => {
    const roomId = validateRoomId(req.params.roomId);
    const match = /^(\d{1,2})\.vtt$/.exec(req.params.file);
    if (!roomId || !match) {
      res.status(400).end();
      return;
    }
    const trackIndex = Number(match[1]);
    const room = rooms.get(roomId);
    const videoUrl = room?.videoUrl;
    if (!room || !videoUrl || !room.embeddedSubtitles.some((track) => track.index === trackIndex)) {
      res.status(404).end();
      return;
    }
    const file = subtitleFile(videoUrl, trackIndex);
    if (!existsSync(file)) {
      res.status(404).end();
      return;
    }
    res.setHeader("Content-Type", "text/vtt; charset=utf-8");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(file);
  });

  app.get("/api/audio/:roomId/:file", (req, res) => {
    const roomId = validateRoomId(req.params.roomId);
    const match = /^(\d{1,2})\.m4a$/.exec(req.params.file);
    if (!roomId || !match) {
      res.status(400).end();
      return;
    }
    const trackIndex = Number(match[1]);
    const room = rooms.get(roomId);
    const videoUrl = room?.videoUrl;
    if (!room || !videoUrl || !room.embeddedAudio.some((track) => track.index === trackIndex)) {
      res.status(404).end();
      return;
    }
    const file = audioFile(videoUrl, trackIndex);
    if (!existsSync(file)) {
      res.status(404).end();
      return;
    }
    res.setHeader("Content-Type", "audio/mp4");
    res.setHeader("Cache-Control", "private, max-age=3600");
    res.sendFile(file);
  });

  const clientDist = config.clientDist ? resolve(config.clientDist) : null;
  if (clientDist && existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: "1h" }));
    app.use((req, res, next) => {
      if (req.method !== "GET" || !req.accepts("html")) return next();
      res.sendFile(join(clientDist, "index.html"));
    });
  }

  let lastTrackSweep = 0;
  const sweeper = setInterval(() => {
    const { changed } = rooms.sweep();
    if (nowMs() - lastTrackSweep > 600_000) {
      lastTrackSweep = nowMs();
      void sweepTrackCache(6 * 3_600_000);
    }
    for (const room of changed) {
      io.to(room.roomId).emit("room:state", publicState(room, nowMs()), nowMs());
      io.to(room.roomId).emit("room:members", publicMembers(room));
    }
  }, 5_000);
  sweeper.unref();

  const close = async (): Promise<void> => {
    clearInterval(sweeper);
    await new Promise<void>((resolve) => io.close(() => resolve()));
    if (httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  };

  return { app, httpServer, io, rooms, config, close };
}
