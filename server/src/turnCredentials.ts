import { createHmac } from "node:crypto";
import type { TurnCredentials } from "../../shared/protocol.ts";

/**
 * coturn REST API credentials: username is "<expiry>:<label>", password is
 * base64(HMAC-SHA1(secret, username)). They expire on their own, so a leaked
 * client credential cannot relay traffic forever.
 */
export function createTurnCredentials(
  secret: string,
  urls: string[],
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
  label = "watch-party",
): TurnCredentials {
  const expiry = nowSeconds + ttlSeconds;
  const username = `${expiry}:${label}`;
  const credential = createHmac("sha1", secret).update(username).digest("base64");
  return {
    iceServers: [{ urls, username, credential }],
    ttlSeconds,
  };
}
