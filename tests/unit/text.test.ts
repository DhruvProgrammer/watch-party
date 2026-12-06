import { describe, expect, it } from "vitest";
import { formatTime, parseRoomInput, srtToVtt } from "../../shared/text.ts";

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

describe("srtToVtt", () => {
  it("drops cue numbers and converts timestamp commas", () => {
    const srt = "1\r\n00:00:01,000 --> 00:00:03,500\r\nHello\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nWorld\r\n";
    const vtt = srtToVtt(srt);
    expect(vtt.startsWith("WEBVTT")).toBe(true);
    expect(vtt).toContain("00:00:01.000 --> 00:00:03.500");
    expect(vtt).toContain("Hello");
    expect(vtt).not.toMatch(/\r/);
  });

  it("keeps numeric cue text", () => {
    const vtt = srtToVtt("1\n00:00:01,000 --> 00:00:02,000\n42\n");
    expect(vtt).toContain("42");
  });

  it("passes through an existing WebVTT file", () => {
    const input = "WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n";
    expect(srtToVtt(input)).toBe(input);
  });
});
