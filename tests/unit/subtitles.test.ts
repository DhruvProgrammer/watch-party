import { describe, expect, it } from "vitest";
import {
  advanceProgress,
  initialProgressState,
  parseAudioTracks,
  parseFormatDuration,
  parseSubtitleTracks,
  ProgressTracker,
} from "../../server/src/subtitles.ts";

describe("parseSubtitleTracks", () => {
  it("keeps subtitle streams in order with ordinal indices", () => {
    const tracks = parseSubtitleTracks({
      streams: [
        { codec_type: "video" },
        { codec_type: "subtitle", tags: { language: "eng", title: "English" } },
        { codec_type: "audio" },
        { codec_type: "subtitle", tags: { language: "hin" } },
      ],
    });
    expect(tracks).toEqual([
      { index: 0, language: "eng", title: "English" },
      { index: 1, language: "hin", title: "" },
    ]);
  });

  it("caps at eight tracks and tolerates junk", () => {
    expect(parseSubtitleTracks(null)).toEqual([]);
    expect(parseSubtitleTracks({ streams: "nope" })).toEqual([]);
    const many = { streams: Array.from({ length: 12 }, () => ({ codec_type: "subtitle" })) };
    expect(parseSubtitleTracks(many)).toHaveLength(8);
  });

  it("parses audio streams with their own ordinals", () => {
    const tracks = parseAudioTracks({
      streams: [
        { codec_type: "video", start_time: "0.000000" },
        { codec_type: "audio", start_time: "1.500000", tags: { language: "eng", title: "English" } },
        { codec_type: "subtitle", tags: { language: "eng" } },
        { codec_type: "audio", start_time: "0.200000", tags: { language: "hin" } },
      ],
    });
    expect(tracks).toEqual([
      { index: 0, language: "eng", title: "English", startOffset: 1.5 },
      { index: 1, language: "hin", title: "", startOffset: 0.2 },
    ]);
  });

  it("measures audio start relative to the video start", () => {
    const payload = {
      streams: [
        { codec_type: "video", start_time: "2.000000" },
        { codec_type: "audio", start_time: "2.500000", tags: { language: "eng" } },
      ],
    };
    expect(parseAudioTracks(payload, 2)[0]?.startOffset).toBe(0.5);
    expect(parseAudioTracks(payload, 0)[0]?.startOffset).toBe(2.5);
  });

  it("skips bitmap subtitles but keeps ffmpeg ordinals", () => {
    const tracks = parseSubtitleTracks({
      streams: [
        { codec_type: "subtitle", codec_name: "hdmv_pgs_subtitle", tags: { language: "eng" } },
        { codec_type: "subtitle", codec_name: "subrip", tags: { language: "eng", title: "English" } },
        { codec_type: "subtitle", codec_name: "dvd_subtitle", tags: { language: "eng" } },
      ],
    });
    expect(tracks).toEqual([{ index: 1, language: "eng", title: "English" }]);
  });
});

describe("parseFormatDuration", () => {
  it("reads the format duration and rejects junk", () => {
    expect(parseFormatDuration({ format: { duration: "3060.616" } })).toBe(3060.616);
    expect(parseFormatDuration({ format: {} })).toBeNull();
    expect(parseFormatDuration({ format: { duration: "N/A" } })).toBeNull();
    expect(parseFormatDuration(null)).toBeNull();
  });
});

describe("advanceProgress", () => {
  it("samples at most once per second and smooths the speed", () => {
    let result = advanceProgress(initialProgressState(), 10, 0, 100);
    expect(result.progress).toEqual({ percent: 10, etaSec: null });
    // Too soon: the out time moves but no event is produced.
    const early = advanceProgress(result.state, 20, 500, 100);
    expect(early.progress).toBeNull();
    result = advanceProgress(early.state, 20, 1000, 100);
    expect(result.progress?.percent).toBe(20);
    expect(result.progress?.etaSec).toBeCloseTo(8, 5);
  });

  it("returns a null ETA without a duration", () => {
    const result = advanceProgress(initialProgressState(), 30, 0, null);
    expect(result.progress).toEqual({ percent: 0, etaSec: null });
  });

  it("caps percent at 99 until the pass finishes", () => {
    const result = advanceProgress(initialProgressState(), 500, 0, 100);
    expect(result.progress?.percent).toBe(99);
  });
});

describe("ProgressTracker", () => {
  it("parses out_time_us across split chunks", () => {
    const events: Array<{ percent: number; etaSec: number | null }> = [];
    let wall = 0;
    const tracker = new ProgressTracker(100, (progress) => events.push(progress), () => wall);
    tracker.push("out_time_us=5");
    tracker.push("000000\nout_time_us=10000000\nframe=1\n");
    expect(events[0]).toEqual({ percent: 5, etaSec: null });
    wall = 1000;
    tracker.push("out_time_us=20000000\n");
    expect(events[1]?.percent).toBe(20);
    expect(events[1]?.etaSec).toBeGreaterThan(0);
  });
});
