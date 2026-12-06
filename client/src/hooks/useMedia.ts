import { useCallback, useEffect, useRef, useState } from "react";

const AUDIO: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};
const VIDEO: MediaTrackConstraints = {
  width: { ideal: 480 },
  height: { ideal: 360 },
  frameRate: { ideal: 20, max: 24 },
  facingMode: "user",
};

export interface MediaController {
  stream: MediaStream | null;
  micOn: boolean;
  camOn: boolean;
  audioOnly: boolean;
  error: string | null;
  devices: { mics: MediaDeviceInfo[]; cams: MediaDeviceInfo[] };
  micId: string | null;
  camId: string | null;
  busy: boolean;
  toggleMic: () => Promise<void>;
  toggleCam: () => Promise<void>;
  setAudioOnly: (value: boolean) => void;
  selectMic: (id: string) => Promise<void>;
  selectCam: (id: string) => Promise<void>;
  clearError: () => void;
}

function describeMediaError(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  switch (name) {
    case "NotAllowedError":
      return "Microphone or camera permission was denied. Allow it in your browser's site settings and try again.";
    case "NotFoundError":
      return "No microphone or camera was found on this device.";
    case "NotReadableError":
      return "The camera or microphone is busy in another app.";
    case "OverconstrainedError":
      return "That device is not available right now.";
    default:
      return "Could not start the microphone or camera.";
  }
}

export function useMedia(): MediaController {
  const streamRef = useRef<MediaStream | null>(null);
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [micOn, setMicOn] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [audioOnly, setAudioOnlyState] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaController["devices"]>({ mics: [], cams: [] });
  const [micId, setMicId] = useState<string | null>(null);
  const [camId, setCamId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshDevices = useCallback(async (): Promise<void> => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setDevices({
        mics: list.filter((device) => device.kind === "audioinput"),
        cams: list.filter((device) => device.kind === "videoinput"),
      });
    } catch {
      // enumeration is best-effort
    }
  }, []);

  useEffect(() => {
    void refreshDevices();
    const handler = (): void => void refreshDevices();
    navigator.mediaDevices?.addEventListener("devicechange", handler);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", handler);
  }, [refreshDevices]);

  useEffect(() => {
    return () => {
      for (const track of streamRef.current?.getTracks() ?? []) track.stop();
      streamRef.current = null;
    };
  }, []);

  const publish = useCallback((next: MediaStream): void => {
    streamRef.current = next;
    setStream(new MediaStream(next.getTracks()));
  }, []);

  const trackConstraints = useCallback(
    (kind: "audio" | "video"): MediaTrackConstraints => ({
      ...(kind === "audio" ? AUDIO : VIDEO),
      ...(kind === "audio" && micId ? { deviceId: { exact: micId } } : {}),
      ...(kind === "video" && camId ? { deviceId: { exact: camId } } : {}),
    }),
    [micId, camId],
  );

  /** Get (or create) the local stream, optionally forcing a camera track. */
  const ensureStream = useCallback(
    async (wantVideo: boolean): Promise<MediaStream | null> => {
      setBusy(true);
      try {
        let current = streamRef.current;
        if (!current) {
          try {
            current = await navigator.mediaDevices.getUserMedia({
              audio: trackConstraints("audio"),
              video: wantVideo ? trackConstraints("video") : false,
            });
          } catch (firstError) {
            if (!wantVideo) throw firstError;
            current = await navigator.mediaDevices.getUserMedia({
              audio: trackConstraints("audio"),
              video: false,
            });
            setError("Camera unavailable; you joined with microphone only.");
          }
          publish(current);
        }
        if (wantVideo && current.getVideoTracks().length === 0) {
          try {
            const videoStream = await navigator.mediaDevices.getUserMedia({
              video: trackConstraints("video"),
            });
            for (const track of videoStream.getVideoTracks()) current.addTrack(track);
            publish(current);
          } catch {
            setError("Camera unavailable on this device.");
          }
        }
        await refreshDevices();
        return current;
      } catch (caught) {
        setError(describeMediaError(caught));
        return null;
      } finally {
        setBusy(false);
      }
    },
    [publish, refreshDevices, trackConstraints],
  );

  const toggleMic = useCallback(async (): Promise<void> => {
    const next = !micOn;
    const current = streamRef.current;
    if (!current || current.getAudioTracks().length === 0) {
      const acquired = await ensureStream(camOn);
      if (!acquired) return;
      for (const track of acquired.getAudioTracks()) track.enabled = next;
      setMicOn(next);
      return;
    }
    for (const track of current.getAudioTracks()) track.enabled = next;
    setMicOn(next);
  }, [camOn, ensureStream, micOn]);

  const toggleCam = useCallback(async (): Promise<void> => {
    const next = !camOn;
    if (next) setAudioOnlyState(false);
    const current = streamRef.current;
    if (!current || current.getVideoTracks().length === 0) {
      if (!next) return;
      const acquired = await ensureStream(true);
      if (!acquired) return;
      for (const track of acquired.getVideoTracks()) track.enabled = true;
      setCamOn(acquired.getVideoTracks().length > 0);
      return;
    }
    for (const track of current.getVideoTracks()) track.enabled = next;
    setCamOn(next);
  }, [camOn, ensureStream]);

  const setAudioOnly = useCallback((value: boolean): void => {
    setAudioOnlyState(value);
    if (value) {
      setCamOn(false);
      for (const track of streamRef.current?.getVideoTracks() ?? []) track.enabled = false;
    }
  }, []);

  const replaceTrack = useCallback(
    async (kind: "audio" | "video", id: string): Promise<void> => {
      const current = streamRef.current;
      if (!current) return;
      try {
        const fresh = await navigator.mediaDevices.getUserMedia({
          [kind]: { ...(kind === "audio" ? AUDIO : VIDEO), deviceId: { exact: id } },
        });
        const nextTrack = kind === "audio" ? fresh.getAudioTracks()[0] : fresh.getVideoTracks()[0];
        if (!nextTrack) return;
        nextTrack.enabled = kind === "audio" ? micOn : camOn;
        for (const old of kind === "audio" ? current.getAudioTracks() : current.getVideoTracks()) {
          current.removeTrack(old);
          old.stop();
        }
        current.addTrack(nextTrack);
        publish(current);
        await refreshDevices();
      } catch (caught) {
        setError(describeMediaError(caught));
      }
    },
    [camOn, micOn, publish, refreshDevices],
  );

  const selectMic = useCallback(
    async (id: string): Promise<void> => {
      setMicId(id);
      await replaceTrack("audio", id);
    },
    [replaceTrack],
  );

  const selectCam = useCallback(
    async (id: string): Promise<void> => {
      setCamId(id);
      await replaceTrack("video", id);
    },
    [replaceTrack],
  );

  return {
    stream,
    micOn,
    camOn,
    audioOnly,
    error,
    devices,
    micId,
    camId,
    busy,
    toggleMic,
    toggleCam,
    setAudioOnly,
    selectMic,
    selectCam,
    clearError: () => setError(null),
  };
}
