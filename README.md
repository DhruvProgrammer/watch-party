# Watch Party

Synchronized watch parties: one video link, everyone on the same second, with chat, mic and camera.

Paste a direct video URL (MP4, WebM or HLS), share the room link, and press play once. Anyone can pause or seek. If someone's connection stalls the whole room waits, then resumes together on a scheduled anchor. No accounts, no uploads, no media stored on the server.

<p align="center">
  <img src="docs/home.png" alt="Watch Party home screen" width="880">
</p>

| Room on desktop | Room on a phone |
| --- | --- |
| ![Room on desktop](docs/room-desktop.png) | ![Room on mobile](docs/room-mobile.png) |

## Features

- **Server-authoritative sync.** State plus an anchor timestamp, never "play now", so late joiners and laggy clients land on the right frame.
- **Buffering-aware pause.** A stalled viewer pauses the room; when they recover everyone resumes together. Stuck viewers can be skipped after a timeout.
- **Seek barrier.** After a seek, every ready listener acknowledges before playback resumes.
- **Clock synchronization.** NTP-style offset estimation with a low-RTT median filter.
- **Drift correction.** Small offsets are fixed by nudging playback rate; large ones by a hard seek.
- **Anyone controls.** Every action is versioned and attributed ("Riya paused").
- **Chat, mic and camera.** WebRTC mesh for calls, Socket.IO for signaling, ephemeral TURN credentials.
- **Responsive.** Phone portrait/landscape, tablet and desktop layouts. 48px touch targets, safe-area insets, `100dvh`.
- **Resilient.** Auto reconnect, stable client identity, duplicate-tab takeover, room cleanup.

## Requirements

- Node.js 20+ (22 recommended)
- A modern browser. Chromium is covered by automated E2E; Firefox and Safari are supported but should be verified on real devices. Camera and mic need HTTPS (or `localhost`).
- For calls across strict networks: a TURN server (coturn) on a VPS.

## Quick start

```bash
npm install
npm run dev
```

Open http://localhost:5173. The Vite dev server proxies Socket.IO and `/api` to the Node server on port 3000.

Production build:

```bash
npm run build
npm start
```

The server serves the built client from `dist/client` and listens on `PORT` (default 3000).

## Configuration

Copy `.env.example` to `.env` and adjust:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `ALLOWED_ORIGIN` | _empty_ | Comma-separated allowed origins. Empty = same-origin only |
| `STUN_URLS` | `stun:stun.l.google.com:19302` | Comma-separated STUN URLs |
| `TURN_URLS` | _empty_ | Comma-separated TURN URLs, e.g. `turn:turn.example.com:3478` |
| `TURN_SECRET` | _empty_ | Shared secret for ephemeral TURN credentials (coturn REST auth) |
| `TURN_USERNAME` / `TURN_PASSWORD` | _empty_ | Static TURN credentials instead of a shared secret |
| `TURN_TTL_SECONDS` | `3600` | Lifetime of issued TURN credentials |
| `MAX_ROOMS` | `200` | Room cap for the process |
| `MAX_MEMBERS_PER_ROOM` | `12` | Members per room |
| `TRUST_PROXY` | `0` | Set to `1` behind Caddy/nginx so per-IP limits read `X-Forwarded-For` |
| `ALLOW_PRIVATE_MEDIA` | `0` | Allow LAN/loopback video hosts (self-hosted media servers, local tests) |
| `PREPARE_TRACKS_ON_LOAD` | `1` | Extract audio/subtitle tracks eagerly on video load (`0` = only on request) |
| `CLIENT_DIST` | `dist/client` | Built client directory |

The server does read video URLs with ffprobe/ffmpeg for track metadata and extraction. Links are validated as `http(s)`, private/LAN hosts are rejected by default (`ALLOW_PRIVATE_MEDIA` opts in), and ffmpeg runs with a protocol whitelist. Video URLs are kept in memory and never logged.

## Architecture

```
browser (React + Vite)  <-- Socket.IO -->  Node (Express + Socket.IO)
        |                                        |
        +-------- WebRTC media (mesh) -----------+   signaling only
        |
        +-------- video bytes from the DDL host (never through this server)
```

- `server/src/syncEngine.ts` is pure: room state in, room state out. No sockets, no timers.
- `server/src/socketHandlers.ts` validates every event, applies rate limits and broadcasts full snapshots.
- `server/src/rooms.ts` owns in-memory rooms and TTL cleanup.
- `shared/` holds the wire protocol and the sync/clock math used by both sides.
- `client/src/` is the React app: `hooks/useRoom`, `hooks/usePeerMesh`, `rtc/PeerMesh`, `components/Player`.

Position math:

```
expected = status === "playing" ? max(position, position + (now - anchorTime) / 1000) : position
```

The `max` makes a scheduled resume (anchor in the future) wait at the pause position instead of jumping backwards.

## Testing

```bash
npm test          # unit + integration + stress (Vitest)
npm run test:e2e  # builds and runs Playwright against the production server
npm run typecheck
```

Coverage includes the sync state machine, clock filtering, URL validation, rate limiting, TURN credential HMACs, room TTLs, multi-client Socket.IO flows (pause, buffering, seek barrier, reconnect, duplicate tabs, signaling isolation, oversized signals, room caps, malformed payloads), a 24-client stress run, and browser E2E for two-browser sync, pause, chat, late join, chat-XSS inertness, mobile overflow, 48px touch targets, rotation, fullscreen call controls and an axe accessibility scan.

The E2E fixture is a 30-second WebM served with HTTP Range support by the test itself.

## Deployment

See `deploy/` for a Caddyfile, `docker-compose.yml`, `coturn.conf` and a PM2 ecosystem file (`ecosystem.config.cjs`).

Short version for a single VPS:

1. Point `watch.example.com` at the VPS. Caddy gets HTTPS automatically.
2. Run the Node app with PM2 or Docker Compose on `127.0.0.1:3000`.
3. Run coturn on the same box for TURN over UDP/TCP 3478 and TLS. Open the relay UDP range.
4. Set `TURN_URLS` and `TURN_SECRET`; the app hands out time-limited credentials.

Render works for the web app and sockets, but **not** for TURN: it cannot expose the UDP relay range. Run coturn on a VPS or use a managed TURN provider.

A TLS TURN listener on port 443 conflicts with Caddy on the same IP. Use a second IP/interface, a different port (5349), or terminate TURN TLS separately.

## Limits

- Rooms are in memory. A restart drops them; clients get a clear join error and can start a new room.
- Mesh calls are meant for small rooms (roughly 4-6 cameras). Use an SFU such as LiveKit beyond that.
- DRM streams and page links (YouTube, Netflix, Drive) are not supported. Direct media URLs only.
- Codec support is the browser's: H.264/AAC MP4 is the safest choice.

## Privacy

Camera and microphone media flow peer to peer and are never recorded. Chat and room state live in memory and vanish with the room. Video URLs are not logged.

## License

MIT
