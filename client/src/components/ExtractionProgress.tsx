import { useEffect, useRef, useState } from "react";
import { formatTime, shouldShowEta } from "../../../shared/text.ts";

export interface ExtractionState {
  percent: number;
  etaSec: number | null;
  stalled?: boolean;
}

interface ExtractionProgressProps {
  progress: ExtractionState | null;
  error?: string | null;
  onRetry?: () => void;
  compact?: boolean;
}

/**
 * Progress for the server-side one-pass extraction.
 * Cosmetic only: without a known duration it stays indeterminate, never fakes a percent.
 */
export function ExtractionProgress({ progress, error, onRetry, compact = false }: ExtractionProgressProps) {
  const startedAt = useRef<number | null>(null);
  const lastMilestone = useRef("none");
  const [announcement, setAnnouncement] = useState("");
  const [, setTick] = useState(0);

  if (progress && startedAt.current === null) startedAt.current = Date.now();
  const elapsedSec = startedAt.current === null ? 0 : (Date.now() - startedAt.current) / 1000;
  const indeterminate = !progress || progress.percent <= 0;
  const showEta =
    !indeterminate &&
    progress?.etaSec !== null &&
    progress?.etaSec !== undefined &&
    shouldShowEta(progress.percent, elapsedSec);
  const milestone = !progress
    ? "none"
    : progress.percent >= 100
      ? "done"
      : progress.percent >= 50
        ? "half"
        : "start";

  // One-second tick so the "estimating…" rule can flip at 15 s.
  useEffect(() => {
    if (!progress || progress.percent >= 100 || progress.stalled) return;
    const timer = window.setInterval(() => setTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, [progress]);

  // Announce only milestones, never every tick.
  useEffect(() => {
    if (milestone === lastMilestone.current) return;
    lastMilestone.current = milestone;
    setAnnouncement(
      milestone === "done"
        ? "Preparation finished."
        : milestone === "half"
          ? "Preparing media, about half done."
          : milestone === "start"
            ? "Preparing audio and subtitles."
            : "",
    );
  }, [milestone]);

  if (error) {
    return (
      <div className={`extraction${compact ? " is-compact" : ""}`} role="status">
        <p className="extraction-text">{error}</p>
        {onRetry ? (
          <button className="btn btn-secondary btn-small" type="button" onClick={onRetry}>
            Retry
          </button>
        ) : null}
        <p className="sr-only" aria-live="polite">
          {error}
        </p>
      </div>
    );
  }

  const text = progress?.stalled
    ? "Connection slow, retrying…"
    : indeterminate
      ? "Preparing audio & subtitles…"
      : `Preparing audio & subtitles… ${progress.percent}%${
          showEta ? ` · ${formatTime(progress.etaSec ?? 0)} left` : " · estimating…"
        }`;

  return (
    <div className={`extraction${compact ? " is-compact" : ""}`}>
      <div
        className={`extraction-bar${indeterminate ? " is-indeterminate" : ""}`}
        role="progressbar"
        aria-label="Preparing audio and subtitles"
        aria-valuemin={0}
        aria-valuemax={100}
        {...(indeterminate ? {} : { "aria-valuenow": progress.percent })}
      >
        <span
          className="extraction-fill"
          style={indeterminate ? undefined : { width: `${progress.percent}%` }}
        />
      </div>
      <p className="extraction-text">{text}</p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
