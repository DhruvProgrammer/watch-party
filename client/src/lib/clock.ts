import { bestClockOffset, type ClockSample } from "../../../shared/syncMath.ts";

/**
 * NTP-style offset between this device and the server clock.
 * Until real samples arrive, a state snapshot's server time seeds the estimate.
 */
export class ClockSync {
  private samples: ClockSample[] = [];
  private offset = 0;
  private seed: number | null = null;

  addSample(sample: ClockSample): void {
    this.samples.push(sample);
    if (this.samples.length > 10) this.samples.shift();
    this.offset = bestClockOffset(this.samples);
  }

  seedFrom(serverTime: number): void {
    if (this.samples.length === 0) this.seed = serverTime - Date.now();
  }

  get synced(): boolean {
    return this.samples.length > 0;
  }

  serverNow(): number {
    return Date.now() + (this.samples.length > 0 ? this.offset : (this.seed ?? 0));
  }
}
