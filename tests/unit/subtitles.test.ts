import { describe, expect, it } from "vitest";
import { parseSubtitleTracks } from "../../server/src/subtitles.ts";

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
});
