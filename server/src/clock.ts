/**
 * Monotonic, epoch-compatible clock.
 *
 * Anchors must survive an NTP step on the VPS: `Date.now()` can jump
 * forwards or backwards, which would break every room's expected position.
 * We keep the wall-clock epoch at boot and advance it with hrtime.
 */
const baseEpochMs = Date.now();
const baseHrtime = process.hrtime.bigint();

export function nowMs(): number {
  const elapsedNs = process.hrtime.bigint() - baseHrtime;
  return baseEpochMs + Math.floor(Number(elapsedNs) / 1_000_000);
}
