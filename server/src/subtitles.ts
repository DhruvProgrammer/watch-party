import { spawn } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { EmbeddedAudio, EmbeddedSubtitle } from "../../shared/protocol.ts";

const BASE_DIR = join(tmpdir(), "watch-party-subtitles");

export function subtitleDir(roomId: string): string {
  return join(BASE_DIR, roomId);
}

export function subtitleFile(roomId: string, trackIndex: number): string {
  return join(subtitleDir(roomId), `${trackIndex}.vtt`);
}

export function subtitleUrl(roomId: string, trackIndex: number): string {
  return `/api/subtitles/${roomId}/${trackIndex}.vtt`;
}

/** Parse ffprobe JSON into the subtitle tracks a user could pick. */
export function parseSubtitleTracks(payload: unknown): EmbeddedSubtitle[] {
  return parseTracks(payload, "subtitle");
}

/** Parse ffprobe JSON into the audio tracks a user could pick. */
export function parseAudioTracks(payload: unknown): EmbeddedAudio[] {
  return parseTracks(payload, "audio");
}

function parseTracks<T extends { index: number; language: string; title: string }>(
  payload: unknown,
  kind: "subtitle" | "audio",
): T[] {
  if (!payload || typeof payload !== "object") return [];
  const streams = (payload as { streams?: unknown }).streams;
  if (!Array.isArray(streams)) return [];
  const tracks: T[] = [];
  for (const stream of streams) {
    if (!stream || typeof stream !== "object") continue;
    const entry = stream as { codec_type?: unknown; tags?: Record<string, unknown> };
    if (entry.codec_type !== kind) continue;
    const language = typeof entry.tags?.language === "string" ? entry.tags.language.slice(0, 12) : "";
    const title = typeof entry.tags?.title === "string" ? entry.tags.title.slice(0, 80) : "";
    tracks.push({ index: tracks.length, language, title } as T);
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
      "stream=codec_type:stream_tags=language,title",
      "-of",
      "json",
      url,
    ],
    timeoutMs,
  );
  const parsed: unknown = JSON.parse(output);
  return { audio: parseAudioTracks(parsed), subtitles: parseSubtitleTracks(parsed) };
}

export function audioFile(roomId: string, trackIndex: number): string {
  return join(subtitleDir(roomId), `audio-${trackIndex}.m4a`);
}

export function audioUrl(roomId: string, trackIndex: number): string {
  return `/api/audio/${roomId}/${trackIndex}.m4a`;
}

/** Extract one audio track to AAC. Audio is interleaved through the file, so this reads it all. */
export async function extractAudio(
  url: string,
  trackIndex: number,
  outFile: string,
  timeoutMs = 0,
): Promise<void> {
  await mkdir(dirname(outFile), { recursive: true });
  await run(
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      url,
      "-map",
      `0:a:${trackIndex}`,
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      outFile,
    ],
    timeoutMs,
  );
  const info = await stat(outFile);
  if (info.size === 0) throw new Error("empty audio file");
}

export async function audioExists(roomId: string, trackIndex: number): Promise<boolean> {
  try {
    const info = await stat(audioFile(roomId, trackIndex));
    return info.size > 0;
  } catch {
    return false;
  }
}

/**
 * Extract one subtitle track to WebVTT. This can read the whole remote file,
 * so the caller decides when to run it and caches the result.
 */
export async function extractSubtitle(
  url: string,
  trackIndex: number,
  outFile: string,
  timeoutMs = 0,
): Promise<void> {
  await mkdir(dirname(outFile), { recursive: true });
  await run(
    "ffmpeg",
    ["-hide_banner", "-loglevel", "error", "-y", "-i", url, "-map", `0:s:${trackIndex}`, "-c:s", "webvtt", outFile],
    timeoutMs,
  );
  const info = await stat(outFile);
  if (info.size === 0) throw new Error("empty subtitle file");
}

export async function clearRoomSubtitles(roomId: string): Promise<void> {
  await rm(subtitleDir(roomId), { recursive: true, force: true });
}

/**
 * Extract every listed audio and subtitle track in one ffmpeg pass.
 * The remote input is read once, so later language choices are instant.
 */
export async function extractMediaTracks(
  url: string,
  roomId: string,
  audioIndices: number[],
  subtitleIndices: number[],
): Promise<void> {
  if (audioIndices.length === 0 && subtitleIndices.length === 0) return;
  await mkdir(subtitleDir(roomId), { recursive: true });
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", url];
  for (const index of audioIndices) {
    args.push(
      "-map",
      `0:a:${index}`,
      "-c:a",
      "aac",
      "-ac",
      "2",
      "-b:a",
      "160k",
      "-movflags",
      "+faststart",
      audioFile(roomId, index),
    );
  }
  for (const index of subtitleIndices) {
    args.push("-map", `0:s:${index}`, "-c:s", "webvtt", subtitleFile(roomId, index));
  }
  await run("ffmpeg", args, 0);
}

export async function subtitleExists(roomId: string, trackIndex: number): Promise<boolean> {
  try {
    const info = await stat(subtitleFile(roomId, trackIndex));
    return info.size > 0;
  } catch {
    return false;
  }
}
