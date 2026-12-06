import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createTurnCredentials } from "../../server/src/turnCredentials.ts";

describe("createTurnCredentials", () => {
  it("uses the coturn REST convention: expiry:label with an HMAC-SHA1 password", () => {
    const creds = createTurnCredentials("topsecret", ["turn:turn.example.com:3478"], 3600, 1_700_000_000, "riya");
    const entry = creds.iceServers[0]!;
    expect(entry.username).toBe("1700003600:riya");
    const expected = createHmac("sha1", "topsecret").update("1700003600:riya").digest("base64");
    expect(entry.credential).toBe(expected);
    expect(entry.urls).toEqual(["turn:turn.example.com:3478"]);
    expect(creds.ttlSeconds).toBe(3600);
  });

  it("produces different credentials for different expiry windows", () => {
    const first = createTurnCredentials("s", ["turn:x"], 60, 1000);
    const second = createTurnCredentials("s", ["turn:x"], 60, 2000);
    expect(first.iceServers[0]!.credential).not.toBe(second.iceServers[0]!.credential);
  });
});
