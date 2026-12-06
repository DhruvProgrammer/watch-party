import { useCallback, useEffect, useRef, useState } from "react";
import { srtToVtt } from "../../../shared/text.ts";

export interface SubtitleTrack {
  name: string;
  url: string;
}

export interface SubtitleController {
  track: SubtitleTrack | null;
  enabled: boolean;
  error: string | null;
  loadFile: (file: File) => Promise<void>;
  loadUrl: (name: string, url: string) => void;
  setEnabled: (value: boolean) => void;
  clear: () => void;
}

/**
 * Local subtitles: loaded from the user's own device, rendered only for them.
 * Deliberately not part of the room state.
 */
export function useSubtitles(): SubtitleController {
  const [track, setTrack] = useState<SubtitleTrack | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);

  const loadFile = useCallback(async (file: File): Promise<void> => {
    const raw = await file.text();
    const vtt = /\.srt$/i.test(file.name) ? srtToVtt(raw) : raw;
    if (!/^\s*WEBVTT/.test(vtt)) {
      setError("That file is not a .vtt or .srt subtitle.");
      return;
    }
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    const url = URL.createObjectURL(new Blob([vtt], { type: "text/vtt" }));
    urlRef.current = url;
    setTrack({ name: file.name, url });
    setEnabled(true);
    setError(null);
  }, []);

  const loadUrl = useCallback((name: string, url: string): void => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setTrack({ name, url });
    setEnabled(true);
    setError(null);
  }, []);

  const clear = useCallback((): void => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
    setTrack(null);
    setEnabled(false);
    setError(null);
  }, []);

  return { track, enabled, error, loadFile, loadUrl, setEnabled, clear };
}
