import { SYNC } from "./constants.ts";

/**
 * Position the room should be at, in seconds, on the server clock.
 *
 * While playing, the anchor may be in the future (scheduled resume), so the
 * result is clamped to the anchor position instead of going backwards.
 */
export function expectedPosition(
  state: { status: string; position: number; anchorTime: number },
  now: number,
): number {
  if (state.status !== "playing") return state.position;
  const elapsed = (now - state.anchorTime) / 1000;
  return Math.max(state.position, state.position + elapsed);
}

export interface ClockSample {
  t0: number;
  serverTime: number;
  t1: number;
}

export interface ClockEstimate {
  offset: number;
  rtt: number;
}

/** Offset = server clock minus local clock, assuming symmetric latency. */
export function clockEstimate(sample: ClockSample): ClockEstimate {
  const rtt = Math.max(0, sample.t1 - sample.t0);
  return { offset: sample.serverTime + rtt / 2 - sample.t1, rtt };
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

/**
 * Median offset of the samples with the lowest round-trip time.
 * Low-RTT samples carry the least uncertainty, so outliers (a stalled
 * packet, a sleeping tab) cannot drag the estimate.
 */
export function bestClockOffset(samples: readonly ClockSample[], keep = SYNC.clockSamples): number {
  const recent = samples.slice(-keep);
  if (recent.length === 0) return 0;
  const estimates = recent.map(clockEstimate).sort((a, b) => a.rtt - b.rtt);
  const trusted = estimates.slice(0, Math.max(1, Math.ceil(estimates.length / 2)));
  return median(trusted.map((estimate) => estimate.offset));
}

export type DriftAction = "none" | "nudge" | "seek";

export interface DriftDecision {
  action: DriftAction;
  /** Playback rate to apply. */
  rate: number;
}

/**
 * Decide how to correct playback drift.
 * `diff` is expected minus current: positive means the client is behind.
 */
export function driftDecision(diff: number): DriftDecision {
  const magnitude = Math.abs(diff);
  if (!Number.isFinite(diff) || magnitude <= SYNC.driftNudgeSeconds) {
    return { action: "none", rate: 1 };
  }
  if (magnitude > SYNC.driftSeekSeconds) {
    return { action: "seek", rate: 1 };
  }
  return { action: "nudge", rate: diff > 0 ? 1 + SYNC.nudgeRate : 1 - SYNC.nudgeRate };
}

/** Clamp a seek target into the known media bounds. */
export function clampSeek(position: number, duration: number | null | undefined): number {
  if (!Number.isFinite(position) || position < 0) return 0;
  if (duration && Number.isFinite(duration) && duration > 0) {
    return Math.min(position, Math.max(0, duration - 0.05));
  }
  return position;
}
