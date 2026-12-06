import type { SignalKind } from "../../shared/protocol.ts";

const SIGNAL_KINDS: readonly SignalKind[] = ["offer", "answer", "ice"];

/** Cap SDP/ICE payloads so one socket cannot push megabytes through the relay. */
export const MAX_SIGNAL_BYTES = 64 * 1024;

export function isSignalKind(value: unknown): value is SignalKind {
  return typeof value === "string" && (SIGNAL_KINDS as readonly string[]).includes(value);
}

export function signalByteSize(payload: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(payload) ?? "", "utf8");
  } catch {
    return Number.POSITIVE_INFINITY;
  }
}

export function isValidSignalPayload(payload: unknown): boolean {
  return signalByteSize(payload) <= MAX_SIGNAL_BYTES;
}
