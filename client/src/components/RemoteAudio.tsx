import { useEffect, useRef } from "react";

function AudioSink({ stream }: { stream: MediaStream }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current;
    if (!audio) return;
    audio.srcObject = stream;
    void audio.play().catch(() => undefined);
    return () => {
      audio.srcObject = null;
    };
  }, [stream]);
  return <audio ref={ref} autoPlay playsInline className="remote-audio" aria-hidden="true" />;
}

/**
 * Remote audio must never live inside a collapsible panel: hiding the panel
 * would silence the call. These sinks stay mounted for the whole room.
 */
export function RemoteAudio({ streams }: { streams: Record<string, MediaStream> }) {
  return (
    <div className="remote-audio-sinks">
      {Object.entries(streams).map(([peerId, stream]) => (
        <AudioSink key={peerId} stream={stream} />
      ))}
    </div>
  );
}
