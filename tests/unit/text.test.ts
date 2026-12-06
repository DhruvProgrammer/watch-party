import { describe, expect, it } from "vitest";
import { formatTime, parseRoomInput } from "../../shared/text.ts";

describe("formatTime", () => {
  it("formats short and long media", () => {
    expect(formatTime(0)).toBe("0:00");
    expect(formatTime(65)).toBe("1:05");
    expect(formatTime(3661)).toBe("1:01:01");
  });

  it("clamps junk input", () => {
    expect(formatTime(-5)).toBe("0:00");
    expect(formatTime(Number.NaN)).toBe("0:00");
  });
});

describe("parseRoomInput", () => {
  it("accepts a bare code", () => {
    expect(parseRoomInput("abc234def567")).toBe("abc234def567");
  });

  it("accepts an invite URL and strips trailing slashes", () => {
    expect(parseRoomInput("https://watch.example.com/r/abc234def567/")).toBe("abc234def567");
  });

  it("rejects junk and injection attempts", () => {
    expect(parseRoomInput("")).toBeNull();
    expect(parseRoomInput("short")).toBeNull();
    expect(parseRoomInput("<script>alert(1)</script>")).toBeNull();
    expect(parseRoomInput("https://example.com/r/../../etc/passwd")).toBeNull();
  });
});
