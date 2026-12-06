import { describe, expect, it } from "vitest";
import {
  sanitizeChat,
  validateClientId,
  validateName,
  validateRoomId,
  validateVideoUrl,
} from "../../server/src/validate.ts";

describe("validateName", () => {
  it("trims, collapses whitespace and caps length", () => {
    expect(validateName("  Riya   Sharma ")).toBe("Riya Sharma");
    expect(validateName("x".repeat(50))).toHaveLength(24);
  });

  it("strips control characters", () => {
    expect(validateName("A\u0000l\u0007i")).toBe("A l i");
  });

  it("rejects empty and non-string input", () => {
    expect(validateName("   ")).toBeNull();
    expect(validateName(42)).toBeNull();
    expect(validateName(null)).toBeNull();
  });
});

describe("validateRoomId", () => {
  it("accepts generated-style codes", () => {
    expect(validateRoomId("abc234def567")).toBe("abc234def567");
    expect(validateRoomId("ABC_def-234")).toBe("ABC_def-234");
  });

  it("rejects short, long or unsafe ids", () => {
    expect(validateRoomId("short")).toBeNull();
    expect(validateRoomId("x".repeat(40))).toBeNull();
    expect(validateRoomId("<script>alert(1)</script>")).toBeNull();
    expect(validateRoomId(123)).toBeNull();
  });
});

describe("validateClientId", () => {
  it("accepts uuid-like ids and rejects junk", () => {
    expect(validateClientId("550e8400-e29b-41d4-a716-446655440000")).toBeTruthy();
    expect(validateClientId("tiny")).toBeNull();
    expect(validateClientId("has spaces here")).toBeNull();
  });

  it("rejects Object.prototype names", () => {
    expect(validateClientId("__proto__")).toBeNull();
    expect(validateClientId("constructor")).toBeNull();
    expect(validateClientId("isPrototypeOf")).toBeNull();
    expect(validateClientId("__defineGetter__")).toBeNull();
    // Not a member of Object.prototype, so it is a harmless id.
    expect(validateClientId("prototype")).toBe("prototype");
  });
});

describe("validateVideoUrl", () => {
  it("accepts http and https", () => {
    const https = validateVideoUrl("https://cdn.example.com/a.mp4");
    expect(https.ok && https.url).toBe("https://cdn.example.com/a.mp4");
    expect(validateVideoUrl("http://example.com/a.mp4").ok).toBe(true);
  });

  it("rejects dangerous or non-media schemes", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "file:///etc/passwd",
      "ftp://example.com/a.mp4",
    ]) {
      expect(validateVideoUrl(bad).ok).toBe(false);
    }
  });

  it("rejects private, loopback and metadata hosts", () => {
    for (const bad of [
      "http://localhost/a.mp4",
      "http://localhost./a.mp4",
      "http://127.0.0.1/a.mp4",
      "http://192.168.1.20/a.mp4",
      "http://10.1.2.3/a.mp4",
      "http://169.254.169.254/latest/meta-data",
      "http://[::1]/a.mp4",
      "http://[::ffff:127.0.0.1]/a.mp4",
      "http://[64:ff9b::7f00:1]/a.mp4",
    ]) {
      expect(validateVideoUrl(bad).ok).toBe(false);
    }
  });

  it("rejects credentials in the URL", () => {
    expect(validateVideoUrl("https://user:pass@example.com/a.mp4").ok).toBe(false);
  });

  it("rejects junk and oversized links", () => {
    expect(validateVideoUrl("not a url").ok).toBe(false);
    expect(validateVideoUrl("").ok).toBe(false);
    expect(validateVideoUrl(`https://example.com/${"a".repeat(3000)}`).ok).toBe(false);
    expect(validateVideoUrl(42).ok).toBe(false);
  });
});

describe("sanitizeChat", () => {
  it("cleans and caps messages", () => {
    expect(sanitizeChat("  hello   <b>world</b> ")).toBe("hello <b>world</b>");
    expect(sanitizeChat("x".repeat(1000))).toHaveLength(500);
  });

  it("rejects empty and non-string input", () => {
    expect(sanitizeChat("\u0000\u0007")).toBeNull();
    expect(sanitizeChat(undefined)).toBeNull();
  });
});
