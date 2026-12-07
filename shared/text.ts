/** Pure formatting and parsing helpers shared by the client and the tests. */

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

/** Accept a bare room code or a full /r/<code> URL. */
export function parseRoomInput(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  let candidate = value;
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const parts = url.pathname.split("/").filter(Boolean);
      candidate = parts[parts.length - 1] ?? "";
    } catch {
      return null;
    }
  }
  candidate = candidate.replace(/\/+$/, "");
  return /^[A-Za-z0-9_-]{8,32}$/.test(candidate) ? candidate : null;
}

/** ISO 639-2/639-3 codes mapped to their ISO 639-1 equivalents where one exists. */
const ISO3_TO_ISO1: Record<string, string> = {
  hin: "hi",
  eng: "en",
  ger: "de",
  deu: "de",
  fre: "fr",
  fra: "fr",
  spa: "es",
  por: "pt",
  rus: "ru",
  jpn: "ja",
  kor: "ko",
  chi: "zh",
  zho: "zh",
  ara: "ar",
  tam: "ta",
  tel: "te",
  ben: "bn",
  mar: "mr",
  guj: "gu",
  kan: "kn",
  mal: "ml",
  pan: "pa",
  urd: "ur",
  ita: "it",
  dut: "nl",
  nld: "nl",
  pol: "pl",
  tur: "tr",
  vie: "vi",
  tha: "th",
  ind: "id",
  may: "ms",
  msa: "ms",
  swe: "sv",
  nor: "no",
  dan: "da",
  fin: "fi",
  cze: "cs",
  ces: "cs",
  hun: "hu",
  rum: "ro",
  ron: "ro",
  ukr: "uk",
  heb: "he",
  gre: "el",
  ell: "el",
  per: "fa",
  fas: "fa",
  nep: "ne",
  sin: "si",
  asm: "as",
  ori: "or",
};

/** Common English names where CLDR prefers a different label. */
const LANGUAGE_LABEL_OVERRIDES: Record<string, string> = {
  bn: "Bengali",
};

export function languageName(code: string | null | undefined): string | null {
  if (!code) return null;
  const value = code.trim().toLowerCase().replace(/_/g, "-");
  if (!value) return null;
  const primary = value.split("-")[0]!;
  if (["und", "unknown", "mul", "zxx"].includes(primary)) return null;

  const base = ISO3_TO_ISO1[primary] ?? primary;
  // Keep region/script subtags so en-IN, es-419, zh-Hant and pt-BR read naturally.
  const rest = value.slice(primary.length);
  // CLDR sometimes prefers a less familiar English name (bn -> "Bangla").
  const override = rest === "" ? LANGUAGE_LABEL_OVERRIDES[base] : undefined;
  if (override) return override;
  for (const candidate of [`${base}${rest}`, base]) {
    try {
      const display = new Intl.DisplayNames(["en"], { type: "language" }).of(candidate);
      if (display && display.toLowerCase() !== candidate && !/unknown/i.test(display)) {
        return display;
      }
    } catch {
      // unsupported tag: try the next candidate
    }
  }
  return null;
}

/** Human label for an embedded audio/subtitle track: language first, title as fallback. */
export function mediaTrackLabel(
  track: { index: number; language: string; title: string },
  kind: "audio" | "subtitle",
): string {
  const language = languageName(track.language);
  const title = track.title.trim();
  const base = language ?? (title || `Track ${track.index + 1}`);
  if (kind === "subtitle" && /forced/i.test(title) && !/forced/i.test(base)) {
    return `${base} (forced)`;
  }
  return base;
}

/** Decode subtitle bytes: BOM-aware, UTF-8 first, Windows-1252 as the fallback. */
export function decodeSubtitleBytes(bytes: Uint8Array): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder("utf-8").decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return repairMojibake(new TextDecoder("windows-1252").decode(bytes));
  }
}

/** Bytes for the characters Windows-1252 puts in 0x80-0x9F (needed to reverse mojibake). */
const CP1252_BYTES: Record<number, number> = {
  0x20ac: 0x80,
  0x201a: 0x82,
  0x0192: 0x83,
  0x201e: 0x84,
  0x2026: 0x85,
  0x2020: 0x86,
  0x2021: 0x87,
  0x02c6: 0x88,
  0x2030: 0x89,
  0x0160: 0x8a,
  0x2039: 0x8b,
  0x0152: 0x8c,
  0x017d: 0x8e,
  0x2018: 0x91,
  0x2019: 0x92,
  0x201c: 0x93,
  0x201d: 0x94,
  0x2022: 0x95,
  0x2013: 0x96,
  0x2014: 0x97,
  0x02dc: 0x98,
  0x2122: 0x99,
  0x0161: 0x9a,
  0x203a: 0x9b,
  0x0153: 0x9c,
  0x017e: 0x9e,
  0x0178: 0x9f,
};

/**
 * Reverse "UTF-8 read as Windows-1252" (â€™ -> ’). Only rewrites when the whole
 * string round-trips to valid UTF-8, so normal text is left untouched.
 */
export function repairMojibake(text: string): string {
  const bytes: number[] = [];
  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 0x100) {
      bytes.push(code);
      continue;
    }
    const mapped = CP1252_BYTES[code];
    if (mapped === undefined) return text;
    bytes.push(mapped);
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return text;
  }
}

/** Shift every WebVTT cue timestamp by `seconds` (used for the per-user subtitle offset). */
export function shiftVtt(input: string, seconds: number): string {
  if (!seconds) return input;
  const stamp = /^(\d+):(\d{2}):(\d{2})\.(\d{3})$/;
  const shift = (value: string): string => {
    const match = stamp.exec(value.trim());
    if (!match) return value;
    const totalMs = Math.max(
      0,
      Math.round(
        (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) + Number(match[4]) / 1000 + seconds) *
          1000,
      ),
    );
    const hours = Math.floor(totalMs / 3_600_000);
    const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
    const secs = Math.floor((totalMs % 60_000) / 1000);
    const ms = totalMs % 1000;
    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${String(ms).padStart(3, "0")}`;
  };
  return input.replace(
    /(\d+:\d{2}:\d{2}\.\d{3})\s*-->\s*(\d+:\d{2}:\d{2}\.\d{3})/g,
    (_match, start: string, end: string) => `${shift(start)} --> ${shift(end)}`,
  );
}

/** Parse "-45.5", "+2", "1:30" or "0:01:30.5" into seconds, clamped to ±24h. */
export function parseOffsetInput(raw: string): number | null {
  const value = raw.trim().replace(",", ".");
  if (!value) return null;
  let sign = 1;
  let rest = value;
  if (rest.startsWith("-")) {
    sign = -1;
    rest = rest.slice(1);
  } else if (rest.startsWith("+")) {
    rest = rest.slice(1);
  }
  const parts = rest.split(":");
  if (parts.length === 0 || parts.length > 3) return null;
  if (parts.some((part) => part === "" || !/^\d+(\.\d+)?$/.test(part))) return null;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + Number(part);
  if (!Number.isFinite(seconds)) return null;
  return Math.max(-86_400, Math.min(86_400, Math.round(sign * seconds * 10) / 10));
}

/** ETA is hidden until there is enough signal: 15 seconds or 3 percent. */
export function shouldShowEta(percent: number, elapsedSec: number): boolean {
  return percent >= 3 || elapsedSec >= 15;
}

/** Convert SubRip (.srt) to WebVTT so the browser can render it. */
export function srtToVtt(input: string): string {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/^\s*WEBVTT/.test(text)) return text;
  const blocks = text
    .split(/\n{2,}/)
    .map((block) => {
      const lines = block.split("\n");
      // Drop the cue index line (a bare number right before the timestamp).
      if (lines.length > 1 && /^\d+$/.test(lines[0]!.trim()) && lines[1]!.includes("-->")) {
        lines.shift();
      }
      return lines
        .join("\n")
        .replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, "$1.$2")
        // ASS/SSA override tags like {\an8} or {\i1} are not VTT.
        .replace(/\{[^}]*\}/g, "")
        .trim();
    })
    .filter((block) => block.length > 0);
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}
