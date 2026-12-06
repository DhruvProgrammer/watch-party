import { useEffect, useState } from "react";
import { SYNC } from "../../../shared/constants.ts";
import type { RoomState } from "../../../shared/protocol.ts";
import { Icon } from "./Icon.tsx";

interface BannersProps {
  room: RoomState;
  serverNow: () => number;
  skipBuffer: (targetId: string) => void;
}

interface Banner {
  id: string;
  tone: "info" | "warn" | "error";
  text: string;
  /** Changing value hidden from screen readers so the live region is not spammed. */
  ticker?: string;
  action?: { label: string; onClick: () => void };
}

export function Banners({ room, serverNow, skipBuffer }: BannersProps) {
  const [, setTick] = useState(0);
  const timed = room.buffering.length > 0 || (room.resumeAt !== null && room.resumeAt > serverNow());
  useEffect(() => {
    if (!timed) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [timed]);

  const now = serverNow();
  const pendingResume = room.resumeAt !== null && room.resumeAt > now;
  const banners: Banner[] = [];

  if (room.pauseReason !== "manual") {
    for (const member of room.buffering) {
      const waited = Math.max(0, (now - member.since) / 1000);
      const stuck = waited >= SYNC.stuckBufferMs / 1000;
      banners.push({
        id: `buffer-${member.id}`,
        tone: stuck ? "error" : "warn",
        text: stuck ? `${member.name} has been stuck for a while.` : `Waiting for ${member.name}…`,
        ticker: `${Math.round(waited)}s`,
        action:
          waited >= SYNC.skipAllowedAfterMs / 1000
            ? { label: "Continue without them", onClick: () => skipBuffer(member.id) }
            : undefined,
      });
    }
  }

  if (room.barrier) {
    banners.push({
      id: `barrier-${room.barrier.id}`,
      tone: "info",
      text: `Seeking to ${Math.floor(room.position)}s. Waiting for ${room.barrier.waitingFor.length} listener(s).`,
    });
  }

  if (room.pauseReason === "manual" && room.pausedBy) {
    banners.push({ id: "paused", tone: "info", text: `Paused by ${room.pausedBy}.` });
  }

  if (pendingResume && room.resumeAt) {
    const seconds = Math.max(0, (room.resumeAt - now) / 1000);
    banners.push({
      id: "resuming",
      tone: "info",
      text: "Everyone is ready. Resuming…",
      ticker: `${seconds.toFixed(1)}s`,
    });
  } else if (room.pendingResume && room.buffering.length === 0 && !room.barrier) {
    banners.push({ id: "ready", tone: "info", text: "Everyone is ready. Resuming…" });
  }

  if (banners.length === 0) return null;

  return (
    <div className="banners" aria-live="polite">
      {banners.map((banner) => (
        <div className={`banner banner-${banner.tone}`} key={banner.id}>
          <Icon name={banner.tone === "info" ? "check" : "warning"} size={16} />
          <span>
            {banner.text}
            {banner.ticker ? (
              <span className="banner-ticker" aria-hidden="true">
                {" "}
                {banner.ticker}
              </span>
            ) : null}
          </span>
          {banner.action ? (
            <button className="btn btn-small btn-secondary" type="button" onClick={banner.action.onClick}>
              {banner.action.label}
            </button>
          ) : null}
        </div>
      ))}
    </div>
  );
}
