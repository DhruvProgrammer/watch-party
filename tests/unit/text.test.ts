import { describe, expect, it } from "vitest";
import { formatTime, languageName, mediaTrackLabel, parseRoomInput, srtToVtt } from "../../shared/text.ts";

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

describe("languageName", () => {
  it("maps ISO codes to readable names", () => {
    expect(languageName("hin")).toBe("Hindi");
    expect(languageName("eng")).toBe("English");
    expect(languageName("ger")).toBe("German");
    expect(languageName("de")).toBe("German");
  });

  it("covers the Indian OTT languages", () => {
    expect(languageName("tam")).toBe("Tamil");
    expect(languageName("tel")).toBe("Telugu");
    expect(languageName("mal")).toBe("Malayalam");
    expect(languageName("kan")).toBe("Kannada");
    expect(languageName("ben")).toBe("Bengali");
    expect(languageName("mar")).toBe("Marathi");
    expect(languageName("guj")).toBe("Gujarati");
    expect(languageName("pan")).toBe("Punjabi");
  });

  it("preserves BCP 47 region and script variants", () => {
    expect(languageName("en-IN")).toContain("English");
    expect(languageName("en-US")).toContain("English");
    expect(languageName("es-419")).toContain("Spanish");
    expect(languageName("zh-Hant")).toContain("Chinese");
    expect(languageName("pt-BR")).toContain("Portuguese");
    expect(languageName("hi-IN")).toContain("Hindi");
  });

  it("returns null for unknown or untagged languages", () => {
    expect(languageName("")).toBeNull();
    expect(languageName("und")).toBeNull();
    expect(languageName("zzz")).toBeNull();
    expect(languageName(null)).toBeNull();
  });
});

describe("mediaTrackLabel", () => {
  it("prefers the language name over a noisy title", () => {
    expect(mediaTrackLabel({ index: 0, language: "hin", title: "HDHub4u.Ag" }, "audio")).toBe("Hindi");
    expect(mediaTrackLabel({ index: 1, language: "eng", title: "HDHub4u.Ag" }, "subtitle")).toBe("English");
  });

  it("marks forced subtitles and falls back to the title", () => {
    expect(mediaTrackLabel({ index: 0, language: "eng", title: "[Forced]" }, "subtitle")).toBe(
      "English (forced)",
    );
    expect(mediaTrackLabel({ index: 2, language: "", title: "Commentary" }, "audio")).toBe("Commentary");
    expect(mediaTrackLabel({ index: 3, language: "", title: "" }, "audio")).toBe("Track 4");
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
