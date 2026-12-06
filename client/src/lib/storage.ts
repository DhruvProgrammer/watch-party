const NAME_KEY = "wp:name";
const CLIENT_KEY = "wp:clientId";

/** Stable id for insecure origins or blocked storage, where randomUUID may throw. */
let memoryFallbackId: string | null = null;

function fallbackId(): string {
  if (memoryFallbackId) return memoryFallbackId;
  const random = Array.from(crypto.getRandomValues(new Uint32Array(2)), (value) =>
    value.toString(36),
  ).join("");
  memoryFallbackId = `guest-${random}`;
  return memoryFallbackId;
}

export function getClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_KEY);
    if (
      existing &&
      /^[A-Za-z0-9_-]{8,64}$/.test(existing) &&
      !Object.hasOwn(Object.prototype, existing)
    ) {
      return existing;
    }
    const id = crypto.randomUUID();
    localStorage.setItem(CLIENT_KEY, id);
    return id;
  } catch {
    const id = fallbackId();
    try {
      localStorage.setItem(CLIENT_KEY, id);
    } catch {
      // storage blocked: the memoized id still keeps this tab consistent
    }
    return id;
  }
}

export function getName(): string {
  try {
    return localStorage.getItem(NAME_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setName(name: string): void {
  try {
    localStorage.setItem(NAME_KEY, name);
  } catch {
    // private mode: keep the name in memory only
  }
}

const AUDIO_DELAY_KEY = "wp:audioDelay";

export function getAudioDelay(): number {
  try {
    const value = Number(localStorage.getItem(AUDIO_DELAY_KEY));
    return Number.isFinite(value) ? Math.max(-5, Math.min(5, value)) : 0;
  } catch {
    return 0;
  }
}

export function setAudioDelay(value: number): void {
  try {
    localStorage.setItem(AUDIO_DELAY_KEY, String(value));
  } catch {
    // private mode: the delay still applies for this session
  }
}

const SUBTITLE_OFFSET_KEY = "wp:subtitleOffset";

export function getSubtitleOffset(): number {
  try {
    const value = Number(localStorage.getItem(SUBTITLE_OFFSET_KEY));
    return Number.isFinite(value) ? Math.max(-86_400, Math.min(86_400, value)) : 0;
  } catch {
    return 0;
  }
}

export function setSubtitleOffset(value: number): void {
  try {
    localStorage.setItem(SUBTITLE_OFFSET_KEY, String(value));
  } catch {
    // private mode: the offset still applies for this session
  }
}
