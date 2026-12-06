# AGENTS.md

Guidance for AI agents and contributors working in this repository.

## Commands

```bash
npm install
npm run dev        # Vite on :5173, API/socket server on :3000
npm run typecheck  # both TS projects
npm test           # unit + integration + stress (Vitest)
npm run test:e2e   # builds, then Playwright against the production server
npm run build && npm start
```

Run `npm run typecheck` and `npm test` before every push. Run `npm run test:e2e` for changes that touch the client, sockets, media or sync.

## GitHub workflow: push one file at a time

The repository owner wants history published incrementally:

- Stage and commit **one file per commit**, then `git push` before starting the next file.
- A file that cannot stand alone (for example a module and its test) may go in one commit together, but never batch unrelated files.
- Do not push a single large commit with the whole change set.
- Check `git status` before each commit; never commit build output, caches, logs or secrets (`dist/`, `node_modules/`, `test-results/`, `playwright-report/`, `.env`, `*.log`).
- Use a clear message per file: `feat(server): add subtitle extraction`, `test: cover audio track parsing`, `docs: describe deployment`.

## Layout

- `server/src/` - Express + Socket.IO server. `syncEngine.ts` is pure state math; keep it free of sockets and timers.
- `shared/` - wire protocol and math used by both sides.
- `client/src/` - React client (`hooks/useRoom`, `rtc/PeerMesh`, `components/Player`).
- `tests/` - Vitest unit, integration and load suites.
- `e2e/` - Playwright browser tests and media fixtures.
- `deploy/` - Caddy, coturn, Compose and PM2 configuration.

## Engineering rules

- Never weaken or delete a test to make the suite pass.
- Seeks, pauses and resumes are server-authoritative and versioned; do not reintroduce "play now" broadcasts.
- Subtitles are per-user; audio language is room-wide. Keep that split.
- Do not log video URLs or platform secrets.
- Browser media support is limited: MP4 (H.264 + AAC) is the safe default. MKV/HEVC/E-AC3 need server-side extraction or transcoding.
- Keep the responsive CSS on the documented clamp/8px/12-column system; avoid arbitrary layout pixels.
