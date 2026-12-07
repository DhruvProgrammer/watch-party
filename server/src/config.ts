import "dotenv/config";

export interface AppConfig {
  port: number;
  /** Empty means "allow any origin" (development and tests only). */
  allowedOrigins: string[];
  turnUrls: string[];
  turnSecret: string | null;
  /** Static TURN credentials (any provider); used when no shared secret is set. */
  turnUsername: string | null;
  turnPassword: string | null;
  turnTtlSeconds: number;
  stunUrls: string[];
  maxRooms: number;
  maxMembersPerRoom: number;
  /** Trust X-Forwarded-For from a reverse proxy (Caddy/nginx) for per-IP limits. */
  trustProxy: boolean;
  /** Allow video URLs on loopback/LAN hosts (self-hosted media, tests). */
  allowPrivateMedia: boolean;
  /** Start extracting tracks as soon as a video's track list is known. */
  prepareTracksOnLoad: boolean;
  /** Directory with the built client, or null to serve API only. */
  clientDist: string | null;
  production: boolean;
}

function intFromEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function listFromEnv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const production = env.NODE_ENV === "production";
  return {
    port: intFromEnv(env.PORT, 3000, 0, 65535),
    allowedOrigins: listFromEnv(env.ALLOWED_ORIGIN),
    turnUrls: listFromEnv(env.TURN_URLS),
    turnSecret: env.TURN_SECRET?.trim() || null,
    turnUsername: env.TURN_USERNAME?.trim() || null,
    turnPassword: env.TURN_PASSWORD?.trim() || null,
    turnTtlSeconds: intFromEnv(env.TURN_TTL_SECONDS, 3600, 60, 86_400),
    stunUrls: listFromEnv(env.STUN_URLS).length > 0 ? listFromEnv(env.STUN_URLS) : ["stun:stun.l.google.com:19302"],
    maxRooms: intFromEnv(env.MAX_ROOMS, 200, 1, 100_000),
    maxMembersPerRoom: intFromEnv(env.MAX_MEMBERS_PER_ROOM, 12, 2, 100),
    trustProxy: env.TRUST_PROXY === "1" || env.TRUST_PROXY === "true",
    allowPrivateMedia: env.ALLOW_PRIVATE_MEDIA === "1" || env.ALLOW_PRIVATE_MEDIA === "true",
    prepareTracksOnLoad: env.PREPARE_TRACKS_ON_LOAD !== "0" && env.PREPARE_TRACKS_ON_LOAD !== "false",
    clientDist: env.CLIENT_DIST?.trim() || "dist/client",
    production,
  };
}
