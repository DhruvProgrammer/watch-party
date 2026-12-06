import { describe, expect, it } from "vitest";
import {
  bestClockOffset,
  clampSeek,
  clockEstimate,
  driftDecision,
  expectedPosition,
  median,
} from "../../shared/syncMath.ts";

describe("expectedPosition", () => {
  it("returns the stored position while paused", () => {
    expect(expectedPosition({ status: "paused", position: 42, anchorTime: 1000 }, 99_000)).toBe(42);
  });

  it("advances with elapsed time while playing", () => {
    expect(expectedPosition({ status: "playing", position: 10, anchorTime: 5000 }, 8000)).toBe(13);
  });

  it("never goes backwards when the anchor is in the future", () => {
    expect(expectedPosition({ status: "playing", position: 10, anchorTime: 9000 }, 8500)).toBe(10);
  });
});

describe("driftDecision", () => {
  it("does nothing inside the nudge window", () => {
    expect(driftDecision(0)).toEqual({ action: "none", rate: 1 });
    expect(driftDecision(-0.2)).toEqual({ action: "none", rate: 1 });
    expect(driftDecision(0.25)).toEqual({ action: "none", rate: 1 });
  });

  it("speeds up when behind and slows down when ahead", () => {
    expect(driftDecision(0.3)).toEqual({ action: "nudge", rate: 1.05 });
    expect(driftDecision(-0.3)).toEqual({ action: "nudge", rate: 0.95 });
  });

  it("hard seeks beyond the threshold", () => {
    expect(driftDecision(1.6).action).toBe("seek");
    expect(driftDecision(-9).action).toBe("seek");
  });

  it("ignores non-finite input", () => {
    expect(driftDecision(Number.NaN)).toEqual({ action: "none", rate: 1 });
  });
});

describe("clock estimation", () => {
  it("computes offset assuming symmetric latency", () => {
    const estimate = clockEstimate({ t0: 1000, serverTime: 5000, t1: 1200 });
    expect(estimate.rtt).toBe(200);
    expect(estimate.offset).toBe(3900);
  });

  it("median handles odd and even counts", () => {
    expect(median([5])).toBe(5);
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 3, 2])).toBe(2.5);
    expect(median([])).toBe(0);
  });

  it("prefers low-RTT samples and ignores a stalled outlier", () => {
    const samples = [
      { t0: 0, serverTime: 1010, t1: 1000 }, // rtt 1000, offset 510
      { t0: 0, serverTime: 1000, t1: 100 }, // rtt 100, offset 950
      { t0: 0, serverTime: 1000, t1: 102 }, // rtt 102, offset 949
      { t0: 0, serverTime: 1000, t1: 104 }, // rtt 104, offset 948
    ];
    const offset = bestClockOffset(samples, 4);
    expect(offset).toBeGreaterThan(940);
    expect(offset).toBeLessThan(960);
  });

  it("returns zero with no samples", () => {
    expect(bestClockOffset([])).toBe(0);
  });
});

describe("clampSeek", () => {
  it("keeps seeks inside the media", () => {
    expect(clampSeek(-5, 100)).toBe(0);
    expect(clampSeek(50, 100)).toBe(50);
    expect(clampSeek(200, 100)).toBeCloseTo(99.95);
  });

  it("does not clamp when duration is unknown", () => {
    expect(clampSeek(5000, null)).toBe(5000);
  });
});
