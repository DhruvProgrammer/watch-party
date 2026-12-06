import { isIP } from "node:net";
import { LIMITS } from "../../shared/constants.ts";

/** Remove control characters and collapse whitespace. */
function cleanText(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const name = cleanText(raw).slice(0, LIMITS.nameMaxLength);
  return name.length > 0 ? name : null;
}

export function validateRoomId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (id.length < LIMITS.roomIdMinLength || id.length > LIMITS.roomIdMaxLength) return null;
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
}

export function validateClientId(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const id = raw.trim();
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(id)) return null;
  // Never let an identity token collide with Object.prototype members.
  return Object.hasOwn(Object.prototype, id) ? null : id;
}

export type UrlValidation = { ok: true; url: string } | { ok: false; error: string };

export function validateVideoUrl(
  raw: unknown,
  options: { allowPrivateHosts?: boolean } = {},
): UrlValidation {
  if (typeof raw !== "string") return { ok: false, error: "Video link must be text." };
  const value = raw.trim();
  if (value.length === 0) return { ok: false, error: "Paste a video link first." };
  if (value.length > LIMITS.videoUrlMaxLength) {
    return { ok: false, error: "That link is too long." };
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { ok: false, error: "That is not a valid URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: "Only http(s) video links are allowed." };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, error: "Links with embedded credentials are not allowed." };
  }
  if (!parsed.hostname) return { ok: false, error: "That link has no host." };
  if (isPrivateHost(parsed.hostname) && !options.allowPrivateHosts) {
    return { ok: false, error: "That host is on a private network. Use a public video URL." };
  }
  return { ok: true, url: parsed.toString() };
}

/** Block loopback/LAN/metadata hosts: every viewer's browser would fetch them. */
function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");

  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;

  // WHATWG serializes ::ffff:127.0.0.1 as ::ffff:7f00:1, which is not a dotted quad.
  if (host.startsWith("::ffff:")) {
    const tail = host.slice("::ffff:".length);
    if (isIP(tail) === 4) return isPrivateV4(tail);
    const groups = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(tail);
    if (groups) {
      const high = Number.parseInt(groups[1]!, 16);
      const low = Number.parseInt(groups[2]!, 16);
      return isPrivateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
    }
    return true;
  }

  if (isIP(host) === 4) return isPrivateV4(host);
  if (isIP(host) === 6) {
    if (host === "::1" || host === "::") return true;
    if (/^f[cd]/.test(host)) return true; // unique local fc00::/7
    if (/^fe[89ab]/.test(host)) return true; // link local fe80::/10
    if (host.startsWith("64:ff9b:")) return true; // NAT64 can map private v4
    if (host.startsWith("2002:")) return true; // 6to4 embeds a v4 address
    return false;
  }
  return false;
}

function isPrivateV4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return false;
  }
  const [a, b] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export function sanitizeChat(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = cleanText(raw).slice(0, LIMITS.chatMaxLength);
  return text.length > 0 ? text : null;
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
