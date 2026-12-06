import { useCallback, useEffect, useRef, useState } from "react";
import { decodeSubtitleBytes, shiftVtt, srtToVtt } from "../../../shared/text.ts";
import { getSubtitleOffset, setSubtitleOffset as persistSubtitleOffset } from "../lib/storage.ts";

export interface SubtitleTrack {
  name: string;
  url: string;
}

export interface SubtitleController {
  track: SubtitleTrack | null;
  enabled: boolean;
  error: string | null;
  /** Per-user offset in seconds, applied when building the track (never to the file). */
  offset: number;
  loadFile: (file: File) => Promise<void>;
  loadUrl: (name: string, url: string) => Promise<void>;
  setEnabled: (value: boolean) => void;
  setOffset: (value: number) => void;
  nudge: (delta: number) => void;
  clear: () => void;
}

/**
 * Local subtitles: loaded from the user's own device or the room's extracted
 * tracks, rendered only for them. Deliberately not part of the room state.
 */
export function useSubtitles(): SubtitleController {
  const [track, setTrack] = useState<SubtitleTrack | null>(null);
  const [enabled, setEnabledState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [offset, setOffsetState] = useState(() => getSubtitleOffset());
  const urlRef = useRef<string | null>(null);
  const rawRef = useRef<string | null>(null);
  const nameRef = useRef<string>("");
  const enabledRef = useRef(false);

  useEffect(() => {
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  /** Rebuild the track blob from the raw VTT with the current offset. */
  const apply = useCallback(
    (name: string, raw: string, offsetValue: number, enabledValue: boolean): void => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      const url = URL.createObjectURL(new Blob([shiftVtt(raw, offsetValue)], { type: "text/vtt" }));
      urlRef.current = url;
      rawRef.current = raw;
      nameRef.current = name;
      enabledRef.current = enabledValue;
      setTrack({ name, url });
      setEnabledState(enabledValue);
      setError(null);
    },
    [],
  );

  const loadFile = useCallback(
    async (file: File): Promise<void> => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const decoded = decodeSubtitleBytes(bytes);
        const vtt = /\.srt$/i.test(file.name) ? srtToVtt(decoded) : decoded;
        if (!/^\s*WEBVTT/.test(vtt)) {
          setError("That file is not a .vtt or .srt subtitle.");
          return;
        }
        apply(file.name, vtt, offset, true);
      } catch {
        setError("Could not read that subtitle file.");
      }
    },
    [apply, offset],
  );

  const loadUrl = useCallback(
    async (name: string, url: string): Promise<void> => {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error("fetch failed");
        const text = await response.text();
        apply(name, text, offset, true);
      } catch {
        setError("Could not load that subtitle.");
      }
    },
    [apply, offset],
  );

  const setEnabled = useCallback((value: boolean): void => {
    enabledRef.current = value;
    setEnabledState(value);
  }, []);

  const setOffset = useCallback(
    (value: number): void => {
      const clamped = Math.max(-86_400, Math.min(86_400, Math.round(value * 10) / 10));
      setOffsetState(clamped);
      persistSubtitleOffset(clamped);
      if (rawRef.current && nameRef.current) {
        apply(nameRef.current, rawRef.current, clamped, enabledRef.current);
      }
    },
    [apply],
  );

  const nudge = useCallback(
    (delta: number): void => {
      setOffset(offset + delta);
    },
    [offset, setOffset],
  );

  const clear = useCallback((): void => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    rawRef.current = null;
    nameRef.current = "";
    enabledRef.current = false;
    setTrack(null);
    setEnabledState(false);
    setError(null);
  }, []);

  return { track, enabled, error, offset, loadFile, loadUrl, setEnabled, setOffset, nudge, clear };
}
