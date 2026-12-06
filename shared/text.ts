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
