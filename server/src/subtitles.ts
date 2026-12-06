import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readdir, rename, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EmbeddedAudio, EmbeddedSubtitle } from "../../shared/protocol.ts";

const BASE_DIR = join(tmpdir(), "watch-party-subtitles");

/** Tracks are cached per movie URL (hashed), so a second room or reload is instant. */
export function mediaKey(videoUrl: string): string {
  return createHash("sha1").update(videoUrl).digest("hex").slice(0, 16);
}

export function trackDir(videoUrl: string): string {
  return join(BASE_DIR, mediaKey(videoUrl));
}

export function subtitleFile(videoUrl: string, trackIndex: number): string {
  return join(trackDir(videoUrl), `${trackIndex}.vtt`);
}

export function audioFile(videoUrl: string, trackIndex: number): string {
  return join(trackDir(videoUrl), `audio-${trackIndex}.m4a`);
}

export function subtitleUrl(roomId: string, trackIndex: number): string {
  return `/api/subtitles/${roomId}/${trackIndex}.vtt`;
}

export function audioUrl(roomId: string, trackIndex: number): string {
  return `/api/audio/${roomId}/${trackIndex}.m4a`;
}

/** Image-based subtitles cannot become WebVTT and would abort a multi-output pass. */
const BITMAP_SUBTITLES = new Set(["hdmv_pgs_subtitle", "dvd_subtitle", "dvb_subtitle", "xsub"]);

/** Parse ffprobe JSON into the subtitle tracks a user could pick. */
export function parseSubtitleTracks(payload: unknown): EmbeddedSubtitle[] {
  return parseTracks(payload, "subtitle");
}

/** Parse ffprobe JSON into the audio tracks a user could pick. */
export function parseAudioTracks(payload: unknown, videoStart = 0): EmbeddedAudio[] {
  return parseTracks<EmbeddedAudio & { startTime?: number }>(payload, "audio").map(
    ({ startTime = 0, ...track }) => ({ ...track, startOffset: round(startTime - videoStart) }),
  );
}

function round(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function firstVideoStart(payload: unknown): number {
  if (!payload || typeof payload !== "object") return 0;
  const streams = (payload as { streams?: unknown }).streams;
  if (!Array.isArray(streams)) return 0;
  for (const stream of streams) {
    if (!stream || typeof stream !== "object") continue;
    const entry = stream as { codec_type?: unknown; start_time?: unknown };
    if (entry.codec_type !== "video") continue;
    const start = Number(entry.start_time);
    return Number.isFinite(start) ? start : 0;
  }
  return 0;
}

function parseTracks<T extends { index: number; language: string; title: string }>(
  payload: unknown,
  kind: "subtitle" | "audio",
): T[] {
  if (!payload || typeof payload !== "object") return [];
  const streams = (payload as { streams?: unknown }).streams;
  if (!Array.isArray(streams)) return [];
  const tracks: T[] = [];
  let seen = 0;
  for (const stream of streams) {
    if (!stream || typeof stream !== "object") continue;
    const entry = stream as {
      codec_type?: unknown;
      codec_name?: unknown;
      tags?: Record<string, unknown>;
    };
    if (entry.codec_type !== kind) continue;
    // `index` must stay the ffmpeg ordinal (-map 0:s:N), so count every stream
    // of this kind, but only offer subtitles ffmpeg can turn into WebVTT.
    const ordinal = seen++;
    if (
      kind === "subtitle" &&
      typeof entry.codec_name === "string" &&
      BITMAP_SUBTITLES.has(entry.codec_name)
    ) {
      continue;
    }
    const language = typeof entry.tags?.language === "string" ? entry.tags.language.slice(0, 12) : "";
    const title = typeof entry.tags?.title === "string" ? entry.tags.title.slice(0, 80) : "";
    const startTime = Number((entry as { start_time?: unknown }).start_time);
    tracks.push({
      index: ordinal,
      language,
      title,
      ...(kind === "audio" ? { startTime: Number.isFinite(startTime) ? startTime : 0 } : {}),
    } as T);
    if (tracks.length >= 8) break;
  }
  return tracks;
}

function run(command: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            child.kill("SIGKILL");
            reject(new Error(`${command} timed out`));
          }, timeoutMs)
        : null;
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => {
      if (timer) clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      if (timer) clearTimeout(timer);
      if (code === 0) resolve(stdout);
      else reject(new Error(`${command} exited ${code}: ${stderr.slice(-400)}`));
    });
  });
}

/** Metadata only: ffprobe reads the header, not the whole file. */
export async function probeMediaTracks(
  url: string,
  timeoutMs = 20_000,
): Promise<{ audio: EmbeddedAudio[]; subtitles: EmbeddedSubtitle[] }> {
  const output = await run(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "stream=codec_type,codec_name,start_time:stream_tags=language,title",
      "-of",
      "json",
      url,
    ],
    timeoutMs,
  );
  const parsed: unknown = JSON.parse(output);
  return {
    audio: parseAudioTracks(parsed, firstVideoStart(parsed)),
    subtitles: parseSubtitleTracks(parsed),
  };
}

export async function subtitleExists(videoUrl: string, trackIndex: number): Promise<boolean> {
  try {
    const info = await stat(subtitleFile(videoUrl, trackIndex));
    return info.size > 0;
  } catch {
    return false;
  }
}

export async function audioExists(videoUrl: string, trackIndex: number): Promise<boolean> {
  try {
    const info = await stat(audioFile(videoUrl, trackIndex));
    return info.size > 0;
  } catch {
    return false;
  }
}

/** Input flags for reading a big file over a slow, flaky tunnel for tens of minutes. */
const INPUT_FLAGS = [
  "-protocol_whitelist",
  "http,https,tcp,tls,crypto", // never let a playlist or redirect reach file:, etc.
  "-reconnect",
  "1",
  "-reconnect_streamed",
  "1",
  "-reconnect_delay_max",
  "10",
  "-rw_timeout",
  "30000000", // 30s without bytes fails instead of hanging forever
];

/**
 * ONE pass over the remote file that writes every wanted audio and subtitle
 * track. MKV interleaves all streams, so reading once costs the same whether
 * we want one track or all of them. Outputs are written as .part and renamed
 * only when the whole pass succeeded.
 */
export async function extractMediaTracks(
  url: string,
  audio: EmbeddedAudio[],
  subtitles: EmbeddedSubtitle[],
  timeoutMs = 0,
): Promise<void> {
  const dir = trackDir(url);
  await mkdir(dir, { recursive: true });
  const outputs: Array<{ tmp: string; final: string }> = [];
  const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...INPUT_FLAGS, "-i", url];

  for (const track of audio) {
    const final = audioFile(url, track.index);
    outputs.push({ tmp: `${final}.part`, final });
    args.push(
      "-map",
      `0:a:${track.index}`,
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-b:a",
      "160k",
      "-af",
      "aresample=async=1:first_pts=0",
      "-f",
      "mp4",
      "-movflags",
      "+faststart",
      `${final}.part`,
    );
  }
  for (const track of subtitles) {
    const final = subtitleFile(url, track.index);
    outputs.push({ tmp: `${final}.part`, final });
    args.push("-map", `0:s:${track.index}`, "-c:s", "webvtt", "-f", "webvtt", `${final}.part`);
  }
  if (outputs.length === 0) return;

  try {
    await run("ffmpeg", args, timeoutMs);
    for (const { tmp, final } of outputs) {
      const info = await stat(tmp);
      if (info.size === 0) throw new Error(`empty output ${final}`);
    }
    for (const { tmp, final } of outputs) await rename(tmp, final);
  } catch (error) {
    for (const { tmp } of outputs) await rm(tmp, { force: true });
    throw error;
  }
}

/** Drop cached tracks nobody has touched for a while (called from the room sweeper). */
export async function sweepTrackCache(maxAgeMs: number, nowMs = Date.now()): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(BASE_DIR);
  } catch {
    return;
  }
  for (const name of entries) {
    const dir = join(BASE_DIR, name);
    try {
      const info = await stat(dir);
      if (nowMs - info.mtimeMs > maxAgeMs) await rm(dir, { recursive: true, force: true });
    } catch {
      // raced with another cleanup
    }
  }
}
