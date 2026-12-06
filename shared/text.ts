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
        .trim();
    })
    .filter((block) => block.length > 0);
  return `WEBVTT\n\n${blocks.join("\n\n")}\n`;
}
