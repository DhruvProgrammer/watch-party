import { describe, expect, it } from "vitest";
import {
  decodeSubtitleBytes,
  formatTime,
  languageName,
  mediaTrackLabel,
  parseOffsetInput,
  parseRoomInput,
  repairMojibake,
  shiftVtt,
  shouldShowEta,
  srtToVtt,
} from "../../shared/text.ts";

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

  it("strips ASS override tags", () => {
    const vtt = srtToVtt("1\n00:00:01,000 --> 00:00:02,000\n{\\an8}Top line {\\i1}italic{\\i0}\n");
    expect(vtt).toContain("Top line italic");
    expect(vtt).not.toContain("{\\an8}");
  });
});

describe("subtitle decoding", () => {
  it("decodes UTF-8, UTF-16LE with a BOM, and Windows-1252", () => {
    expect(decodeSubtitleBytes(new TextEncoder().encode("héllo ♪"))).toBe("héllo ♪");
    const utf16 = new Uint8Array([0xff, 0xfe, ...new Uint8Array(Buffer.from("héllo", "utf16le"))]);
    expect(decodeSubtitleBytes(utf16)).toBe("héllo");
    // 0xE9 alone is invalid UTF-8, so the Windows-1252 fallback handles it.
    expect(decodeSubtitleBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
  });

  it("repairs UTF-8 text misread as Windows-1252", () => {
    expect(repairMojibake("donâ€™t")).toBe("don’t");
    expect(repairMojibake("â™ª")).toBe("♪");
    expect(repairMojibake("plain text")).toBe("plain text");
  });
});

describe("subtitle timing", () => {
  it("shows the ETA only after 15 seconds or 3 percent", () => {
    expect(shouldShowEta(0, 0)).toBe(false);
    expect(shouldShowEta(2, 14)).toBe(false);
    expect(shouldShowEta(3, 1)).toBe(true);
    expect(shouldShowEta(1, 15)).toBe(true);
  });

  it("shifts cue timestamps without touching the text", () => {
    const vtt = "WEBVTT\n\n00:00:10.000 --> 00:00:12.000\nHi\n";
    expect(shiftVtt(vtt, 2.5)).toContain("00:00:12.500 --> 00:00:14.500");
    expect(shiftVtt(vtt, -2)).toContain("00:00:08.000 --> 00:00:10.000");
    expect(shiftVtt(vtt, 0)).toBe(vtt);
  });

  it("clamps shifted cues at zero", () => {
    const vtt = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHi\n";
    expect(shiftVtt(vtt, -10)).toContain("00:00:00.000 --> 00:00:00.000");
  });

  it("parses offset input in seconds or clock form", () => {
    expect(parseOffsetInput("-45.5")).toBe(-45.5);
    expect(parseOffsetInput("+2")).toBe(2);
    expect(parseOffsetInput("1:30")).toBe(90);
    expect(parseOffsetInput("0:01:30.5")).toBe(90.5);
    expect(parseOffsetInput("0,5")).toBe(0.5);
    expect(parseOffsetInput("abc")).toBeNull();
    expect(parseOffsetInput("1:2:3:4")).toBeNull();
    expect(parseOffsetInput("999999")).toBe(86_400);
  });
});
