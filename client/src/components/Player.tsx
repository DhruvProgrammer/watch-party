import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ControlAck, RoomState } from "../../../shared/protocol.ts";
import { clampSeek, driftDecision, expectedPosition } from "../../../shared/syncMath.ts";
import { mediaTrackLabel } from "../../../shared/text.ts";
import { useKeyboardShortcuts } from "../hooks/useKeyboardShortcuts.ts";
import type { SubtitleController } from "../hooks/useSubtitles.ts";
import { formatTime } from "../lib/format.ts";
import { ExtractionProgress, type ExtractionState } from "./ExtractionProgress.tsx";
import { Icon } from "./Icon.tsx";

interface AudioTrackLike {
  id: string;
  label: string;
  language: string;
  enabled: boolean;
}

interface AudioTrackListLike {
  length: number;
  [index: number]: AudioTrackLike;
}

/** Safari exposes multiple audio tracks on the media element; Chrome and Firefox do not. */
function audioTrackList(video: HTMLVideoElement | null): AudioTrackListLike | null {
  if (!video) return null;
  const list = (video as HTMLVideoElement & { audioTracks?: AudioTrackListLike }).audioTracks;
  return list && list.length > 0 ? list : null;
}

interface PlayerProps {
  room: RoomState;
  serverNow: () => number;
  control: (action: "play" | "pause" | "seek", position?: number) => Promise<ControlAck>;
  reportBufferStart: () => void;
  reportBufferReady: () => void;
  reportBarrierReady: (barrierId: number) => void;
  reportVideoLoaded: (duration: number | null) => void;
  micOn: boolean;
  camOn: boolean;
  onToggleMic: () => void;
  onToggleCam: () => void;
  /** False while the socket is reconnecting or gone: pause instead of drifting alone. */
  active: boolean;
  subtitles: SubtitleController;
  embeddedSubtitles: RoomState["embeddedSubtitles"];
  subtitleReady: Record<number, { url?: string; error?: string }>;
  onRequestSubtitle: (
    trackIndex: number,
  ) => Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }>;
  selectAudioLanguage: (language: string) => void;
  /** An alternate audio track is being extracted for the selected language. */
  preparingAudio: boolean;
  /** Extracted alternate audio track, played in lockstep with the muted video. */
  alternateAudio: { url: string; label: string; startOffset: number } | null;
  /** Per-user audio delay in seconds, applied on top of the track offset. */
  audioDelay: number;
  extraction: ExtractionState | null;
  extractionError: string | null;
  onRetryAudio: () => void;
}

function isIOS(): boolean {
  return (
    /iP(hone|ad|od)/.test(navigator.userAgent) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

function mediaErrorMessage(video: HTMLVideoElement): string {
  const code = video.error?.code;
  if (code === 2) {
    // MEDIA_ERR_NETWORK
    return "The video could not be downloaded. The link may have expired, be blocked by the host, or need a different network.";
  }
  if (code === 3 || code === 4) {
    // MEDIA_ERR_DECODE / MEDIA_ERR_SRC_NOT_SUPPORTED
    return "This format can't play here. Try an MP4 file with H.264 video and AAC audio.";
  }
  return "The video stopped unexpectedly. Try reloading the link.";
}

export function Player({
  room,
  serverNow,
  control,
  reportBufferStart,
  reportBufferReady,
  reportBarrierReady,
  reportVideoLoaded,
  micOn,
  camOn,
  onToggleMic,
  onToggleCam,
  active,
  subtitles,
  embeddedSubtitles,
  subtitleReady,
  onRequestSubtitle,
  selectAudioLanguage,
  preparingAudio,
  alternateAudio,
  audioDelay,
  extraction,
  extractionError,
  onRetryAudio,
}: PlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const roomRef = useRef(room);
  roomRef.current = room;
  const serverNowRef = useRef(serverNow);
  serverNowRef.current = serverNow;

  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [needsGesture, setNeedsGesture] = useState(false);
  const [fakeFullscreen, setFakeFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [pendingSeek, setPendingSeek] = useState<number | null>(null);
  const [showControls, setShowControls] = useState(true);
  const [mediaReady, setMediaReady] = useState(false);
  const [audioTracks, setAudioTracks] = useState<AudioTrackLike[]>([]);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [ccMenuOpen, setCcMenuOpen] = useState(false);
  const [pendingSubtitles, setPendingSubtitles] = useState<number[]>([]);
  const subtitleInputRef = useRef<HTMLInputElement>(null);
  const lastSubtitleRequestRef = useRef<{ index: number; label: string } | null>(null);
  const alternateAudioRef = useRef<HTMLAudioElement>(null);
  const alternateActiveRef = useRef(false);
  alternateActiveRef.current = Boolean(alternateAudio);
  const audioPrefsRef = useRef({ volume: 1, muted: false });
  const audioDelayRef = useRef(audioDelay);
  audioDelayRef.current = audioDelay;

  const reportedBufferRef = useRef(false);
  const lastBarrierRef = useRef<number | null>(null);
  const pendingBarrierRef = useRef<number | null>(null);
  const bufferTimerRef = useRef<number | null>(null);
  const resumeTimerRef = useRef<number | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const ios = useMemo(isIOS, []);

  // A lost or replaced connection must not keep playing audio alone.
  useEffect(() => {
    if (active) return;
    videoRef.current?.pause();
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
  }, [active]);

  // Apply the room's audio language where the browser exposes audio tracks.
  useEffect(() => {
    const list = audioTrackList(videoRef.current);
    if (!list || !room.audioLanguage) return;
    const wanted = room.audioLanguage.toLowerCase();
    for (let index = 0; index < list.length; index += 1) {
      const track = list[index]!;
      const matches =
        track.language?.toLowerCase() === wanted || track.label?.toLowerCase() === wanted;
      track.enabled = matches;
    }
  }, [room.audioLanguage, audioTracks]);

  // Only one track menu at a time; click anywhere else to close.
  useEffect(() => {
    if (!ccMenuOpen && !audioMenuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as HTMLElement | null;
      if (target?.closest(".player-menu")) return;
      setCcMenuOpen(false);
      setAudioMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [ccMenuOpen, audioMenuOpen]);

  // Local subtitle rendering: never synced to the room.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    let trackElement = video.querySelector<HTMLTrackElement>("track[data-local-subtitles]");
    if (!subtitles.track || !subtitles.enabled) {
      trackElement?.remove();
      return;
    }
    if (!trackElement) {
      trackElement = document.createElement("track");
      trackElement.dataset.localSubtitles = "1";
      trackElement.kind = "subtitles";
      trackElement.label = subtitles.track.name;
      trackElement.srclang = "en";
      video.appendChild(trackElement);
    }
    trackElement.src = subtitles.track.url;
    trackElement.default = true;
    const show = (): void => {
      if (trackElement?.track) trackElement.track.mode = "showing";
    };
    trackElement.addEventListener("load", show);
    show();
    return () => {
      trackElement?.removeEventListener("load", show);
    };
  }, [subtitles.track, subtitles.enabled]);

  // Play the extracted audio track in lockstep with the (muted) video.
  useEffect(() => {
    const audio = alternateAudioRef.current;
    const video = videoRef.current;
    if (!audio || !video) return;
    if (!alternateAudio) {
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      video.muted = audioPrefsRef.current.muted;
      video.volume = audioPrefsRef.current.volume;
      return;
    }

    video.muted = false;
    audio.src = alternateAudio.url;
    audio.volume = audioPrefsRef.current.volume;
    audio.muted = audioPrefsRef.current.muted;
    audio.load();

    const sync = (): void => {
      if (!audio.getAttribute("src")) return;
      const target = video.currentTime - alternateAudio.startOffset - audioDelayRef.current;
      const diff = target - audio.currentTime;
      if (Math.abs(diff) > 0.5) {
        audio.currentTime = target;
        audio.playbackRate = video.playbackRate;
      } else if (Math.abs(diff) > 0.1) {
        // Nudge instead of jump: a hard seek every time is audible.
        audio.playbackRate = video.playbackRate + (diff > 0 ? 0.03 : -0.03);
      } else {
        audio.playbackRate = video.playbackRate;
      }
      if (video.paused && !audio.paused) audio.pause();
      else if (!video.paused && audio.paused) {
        void audio
          .play()
          .then(() => {
            // Only mute the movie once the alternate track is really audible.
            if (videoRef.current) videoRef.current.muted = true;
          })
          .catch(() => {
            // Autoplay blocked or the file failed: keep the movie audible.
            if (videoRef.current) videoRef.current.muted = audioPrefsRef.current.muted;
          });
      }
      if (!audio.paused) video.muted = true;
    };

    const timer = window.setInterval(sync, 500);
    audio.addEventListener("loadedmetadata", sync);
    video.addEventListener("seeked", sync);
    video.addEventListener("pause", sync);
    video.addEventListener("play", sync);
    sync();

    return () => {
      window.clearInterval(timer);
      audio.removeEventListener("loadedmetadata", sync);
      video.removeEventListener("seeked", sync);
      video.removeEventListener("pause", sync);
      video.removeEventListener("play", sync);
      audio.pause();
      audio.removeAttribute("src");
      video.muted = audioPrefsRef.current.muted;
    };
  }, [alternateAudio]);

  // Auto-show a subtitle as soon as its extraction finishes, and clear failures.
  useEffect(() => {
    for (const index of pendingSubtitles) {
      const ready = subtitleReady[index];
      if (!ready) continue;
      if (ready.url) {
        const track = embeddedSubtitles.find((entry) => entry.index === index);
        void subtitles.loadUrl(track ? mediaTrackLabel(track, "subtitle") : `Track ${index + 1}`, ready.url);
      }
      setPendingSubtitles((previous) => previous.filter((entry) => entry !== index));
      break;
    }
  }, [subtitleReady, pendingSubtitles, embeddedSubtitles, subtitles.loadUrl]);

  const requestSubtitleTrack = (index: number, label: string): void => {
    lastSubtitleRequestRef.current = { index, label };
    setPendingSubtitles((previous) => (previous.includes(index) ? previous : [...previous, index]));
    void onRequestSubtitle(index).then((result) => {
      if (result.url) void subtitles.loadUrl(label, result.url);
      if (result.url || !result.ok) {
        setPendingSubtitles((previous) => previous.filter((entry) => entry !== index));
      }
    });
  };

  const retrySubtitle = (): void => {
    const last = lastSubtitleRequestRef.current;
    if (last) requestSubtitleTrack(last.index, last.label);
  };

  const chooseLanguage = (track: AudioTrackLike): void => {
    const language = track.language || track.label;
    if (!language) return;
    selectAudioLanguage(language);
    const list = audioTrackList(videoRef.current);
    if (list) {
      for (let index = 0; index < list.length; index += 1) {
        const entry = list[index]!;
        entry.enabled = entry.id === track.id;
      }
    }
    setAudioTracks((previous) => previous.map((entry) => ({ ...entry, enabled: entry.id === track.id })));
    setAudioMenuOpen(false);
  };

  const attemptPlay = useCallback(async (): Promise<void> => {
    if (!activeRef.current) return;
    const video = videoRef.current;
    if (!video || !video.paused) return;
    try {
      await video.play();
      setNeedsGesture(false);
    } catch {
      setNeedsGesture(true);
    }
  }, []);

  /** Route volume/mute to the native video, or to the alternate audio when it is active. */
  const applyAudioPrefs = useCallback((): void => {
    const video = videoRef.current;
    const audio = alternateAudioRef.current;
    const prefs = audioPrefsRef.current;
    if (video) {
      if (alternateActiveRef.current) video.muted = true;
      else {
        video.volume = prefs.volume;
        video.muted = prefs.muted;
      }
    }
    if (audio) {
      audio.volume = prefs.volume;
      audio.muted = prefs.muted;
    }
  }, []);

  const clearBufferTimer = useCallback((): void => {
    if (bufferTimerRef.current !== null) {
      window.clearTimeout(bufferTimerRef.current);
      bufferTimerRef.current = null;
    }
  }, []);

  // Load the source, with hls.js only where HLS is not native.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !room.videoUrl) return;
    let cancelled = false;
    let hls: { destroy: () => void } | null = null;
    setMediaError(null);
    setEnded(false);
    setNeedsGesture(false);
    setMediaReady(false);

    const url = room.videoUrl;
    const isHls = /\.m3u8(\?|#|$)/i.test(url);
    const nativeHls = video.canPlayType("application/vnd.apple.mpegurl") !== "";

    if (isHls && !nativeHls) {
      void import("hls.js").then(({ default: Hls }) => {
        if (cancelled || !Hls.isSupported()) {
          if (!cancelled) video.src = url;
          return;
        }
        const instance = new Hls({ enableWorker: true });
        hls = instance;
        instance.loadSource(url);
        instance.attachMedia(video);
        instance.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) setMediaError("This stream could not be played. It may have expired or blocked this site.");
        });
      });
    } else {
      video.src = url;
      video.load();
    }

    return () => {
      cancelled = true;
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
    };
  }, [room.videoUrl]);

  // Apply authoritative room state to the media element.
  useEffect(() => {
    if (resumeTimerRef.current !== null) {
      window.clearTimeout(resumeTimerRef.current);
      resumeTimerRef.current = null;
    }
    const video = videoRef.current;
    if (!video || !room.videoUrl || !mediaReady || video.readyState < 1) return;
    const expected = clampSeek(
      expectedPosition(room, serverNowRef.current()),
      Number.isFinite(video.duration) ? video.duration : null,
    );
    let didSeek = false;

    if (room.status === "playing") {
      if (Math.abs(video.currentTime - expected) > 0.4) {
        video.currentTime = expected;
        didSeek = true;
      }
      const delay = room.anchorTime - serverNowRef.current();
      // A scheduled group resume is authoritative: never start before its anchor.
      if (delay > 50) {
        resumeTimerRef.current = window.setTimeout(() => {
          resumeTimerRef.current = null;
          const state = roomRef.current;
          if (!activeRef.current || state.status !== "playing") return;
          void attemptPlay();
        }, delay);
      } else {
        void attemptPlay();
      }
      video.playbackRate = 1;
    } else {
      if (!video.paused) video.pause();
      if (Math.abs(video.currentTime - expected) > 0.4) {
        video.currentTime = expected;
        didSeek = true;
      }
      video.playbackRate = 1;
      setNeedsGesture(false);
    }

    if (room.barrier && lastBarrierRef.current !== room.barrier.id) {
      if (didSeek || video.seeking || Math.abs(video.currentTime - expected) > 0.1) {
        pendingBarrierRef.current = room.barrier.id;
        if (!didSeek && !video.seeking) video.currentTime = expected;
      } else {
        lastBarrierRef.current = room.barrier.id;
        reportBarrierReady(room.barrier.id);
      }
    }
  }, [room, mediaReady, attemptPlay, reportBarrierReady]);

  // Drift correction: hard seek, soft rate nudge, or nothing.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const video = videoRef.current;
      const state = roomRef.current;
      if (!video || !state.videoUrl || !activeRef.current) return;
      if (state.status !== "playing") return;
      if (serverNowRef.current() < state.anchorTime) return;
      // The room is playing but this element is paused (OS pause, headphones
      // unplugged, backgrounding): try to rejoin instead of silently diverging.
      if (video.paused) {
        if (!video.ended && video.readyState >= 1) void attemptPlay();
        return;
      }
      if (video.seeking || state.buffering.length > 0 || state.barrier) return;
      const expected = expectedPosition(state, serverNowRef.current());
      const decision = driftDecision(expected - video.currentTime);
      if (decision.action === "seek") video.currentTime = expected;
      else video.playbackRate = decision.action === "nudge" ? decision.rate : 1;
    }, 2000);
    return () => window.clearInterval(timer);
  }, [attemptPlay]);

  const unlockPlayback = async (): Promise<void> => {
    const video = videoRef.current;
    if (!video) return;
    const state = roomRef.current;
    if (state.status !== "playing") {
      // The room paused while the prompt was up: sync the frame, do not play alone.
      setNeedsGesture(false);
      const expected = expectedPosition(state, serverNowRef.current());
      if (Math.abs(video.currentTime - expected) > 0.1) video.currentTime = expected;
      return;
    }
    try {
      await video.play();
      setNeedsGesture(false);
    } catch {
      setNeedsGesture(true);
    }
  };

  const togglePlay = useCallback((): void => {
    if (needsGesture) {
      void unlockPlayback();
      return;
    }
    if (ended) {
      setEnded(false);
      void control("seek", 0).then(() => control("play"));
      return;
    }
    void control(roomRef.current.status === "playing" ? "pause" : "play");
  }, [control, ended, needsGesture]);

  const seekBy = useCallback(
    (seconds: number): void => {
      const video = videoRef.current;
      if (!video) return;
      void control("seek", clampSeek(video.currentTime + seconds, video.duration));
    },
    [control],
  );

  const toggleMute = useCallback((): void => {
    audioPrefsRef.current.muted = !audioPrefsRef.current.muted;
    setMuted(audioPrefsRef.current.muted);
    applyAudioPrefs();
  }, [applyAudioPrefs]);

  const toggleFullscreen = useCallback((): void => {
    const shell = shellRef.current;
    if (!shell) return;
    if (fakeFullscreen) {
      setFakeFullscreen(false);
      return;
    }
    if (ios || !document.fullscreenEnabled || !shell.requestFullscreen) {
      setFakeFullscreen(true);
      return;
    }
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void shell.requestFullscreen().catch(() => setFakeFullscreen(true));
    }
  }, [fakeFullscreen, ios]);

  useKeyboardShortcuts({ togglePlay, seekBy, toggleMute, toggleFullscreen }, Boolean(room.videoUrl));

  useEffect(() => {
    const onFullscreenChange = (): void => setNativeFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener("fullscreenchange", onFullscreenChange);
    return () => document.removeEventListener("fullscreenchange", onFullscreenChange);
  }, []);

  useEffect(() => {
    if (!fakeFullscreen) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setFakeFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fakeFullscreen]);

  useEffect(() => {
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    if (!playing) {
      setShowControls(true);
      return;
    }
    hideTimerRef.current = window.setTimeout(() => setShowControls(false), 3000);
    return () => {
      if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    };
  }, [playing]);

  const pokeControls = (): void => {
    setShowControls(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    if (playing) hideTimerRef.current = window.setTimeout(() => setShowControls(false), 3000);
  };

  const mixedContent = room.videoUrl?.startsWith("http:") && window.location.protocol === "https:";
  const fullscreen = nativeFullscreen || fakeFullscreen;
  const seekValue = pendingSeek ?? currentTime;
  const maxDuration = duration || 0;

  // Prefer the room's embedded audio list (works everywhere) over native tracks (Safari only).
  const languageOptions =
    room.embeddedAudio.length > 0
      ? room.embeddedAudio.map((track) => ({
          key: `embedded-${track.index}`,
          label: `${mediaTrackLabel(track, "audio")}${
            preparingAudio &&
            track.language &&
            room.audioLanguage &&
            track.language.toLowerCase() === room.audioLanguage.toLowerCase()
              ? " · extracting…"
              : ""
          }`,
          selected: Boolean(
            track.language &&
              room.audioLanguage &&
              track.language.toLowerCase() === room.audioLanguage.toLowerCase(),
          ),
          onSelect: () => {
            if (track.language) selectAudioLanguage(track.language);
            setAudioMenuOpen(false);
          },
        }))
      : audioTracks.map((track) => ({
          key: track.id,
          label: track.label || track.language || "Audio track",
          selected: track.enabled,
          onSelect: () => chooseLanguage(track),
        }));

  return (
    <div
      ref={shellRef}
      className={`player-shell${fullscreen ? " is-fullscreen" : ""}${showControls || !playing ? " show-controls" : ""}`}
      onPointerMove={pokeControls}
    >
      <div className="player-stage">
        <video
          ref={videoRef}
          className="player-video"
          playsInline
          preload="metadata"
          onClick={() => {
            pokeControls();
            if (!needsGesture) togglePlay();
          }}
          onLoadedMetadata={() => {
            const video = videoRef.current;
            if (!video) return;
            setDuration(Number.isFinite(video.duration) ? video.duration : 0);
            setMediaReady(true);
            reportVideoLoaded(Number.isFinite(video.duration) ? video.duration : null);
            if (video.videoWidth === 0 && video.videoHeight === 0) {
              setMediaError(
                "This device can't decode the video track (probably HEVC or 10-bit H.264). Audio may still play. Try an H.264 MP4.",
              );
            }
            const list = audioTrackList(video);
            if (list) {
              const tracks: AudioTrackLike[] = [];
              for (let index = 0; index < list.length; index += 1) {
                const track = list[index]!;
                tracks.push({
                  id: track.id,
                  label: track.label,
                  language: track.language,
                  enabled: track.enabled,
                });
              }
              setAudioTracks(tracks);
            }
          }}
          onTimeUpdate={() => {
            const video = videoRef.current;
            if (video) setCurrentTime(video.currentTime);
          }}
          onPlay={() => {
            setPlaying(true);
            setEnded(false);
          }}
          onPause={() => {
            setPlaying(false);
            const video = videoRef.current;
            const state = roomRef.current;
            if (!video || video.ended || state.status !== "playing") return;
            // A pause we did not ask for (OS, device change, backgrounding):
            // retry shortly unless the room itself pauses in the meantime.
            window.setTimeout(() => {
              if (!activeRef.current) return;
              if (roomRef.current.status === "playing" && !videoRef.current?.ended) void attemptPlay();
            }, 600);
          }}
          onWaiting={() => {
            const video = videoRef.current;
            if (!video || roomRef.current.status !== "playing" || video.paused) return;
            clearBufferTimer();
            bufferTimerRef.current = window.setTimeout(() => {
              bufferTimerRef.current = null;
              if (video.readyState < 3 && !video.paused) {
                reportedBufferRef.current = true;
                reportBufferStart();
              }
            }, 800);
          }}
          onCanPlay={() => {
            clearBufferTimer();
            if (reportedBufferRef.current) {
              reportedBufferRef.current = false;
              reportBufferReady();
            }
          }}
          onPlaying={() => {
            clearBufferTimer();
            if (reportedBufferRef.current) {
              reportedBufferRef.current = false;
              reportBufferReady();
            }
          }}
          onSeeked={() => {
            const pending = pendingBarrierRef.current;
            pendingBarrierRef.current = null;
            if (
              pending !== null &&
              roomRef.current.barrier?.id === pending &&
              lastBarrierRef.current !== pending
            ) {
              lastBarrierRef.current = pending;
              reportBarrierReady(pending);
            }
          }}
          onVolumeChange={() => {
            if (alternateActiveRef.current) return;
            const video = videoRef.current;
            if (!video) return;
            audioPrefsRef.current = { volume: video.volume, muted: video.muted };
            setVolume(video.volume);
            setMuted(video.muted);
          }}
          onEnded={() => {
            setEnded(true);
            setPlaying(false);
          }}
          onError={() => {
            const video = videoRef.current;
            if (video) setMediaError(mediaErrorMessage(video));
          }}
        />

        {!playing && !needsGesture && room.status === "playing" && !mediaError ? (
          <div className="player-spinner" role="status" aria-label="Loading video" />
        ) : null}

        {room.buffering.length > 0 ? (
          <div className="player-waiting" role="status">
            <span className="spinner" aria-hidden="true" />
            Waiting for {room.buffering.map((member) => member.name).join(", ")}…
          </div>
        ) : null}

        {room.barrier ? (
          <div className="player-waiting" role="status">
            <span className="spinner" aria-hidden="true" />
            Syncing everyone after the seek…
          </div>
        ) : null}

        {pendingSubtitles.length > 0 ? (
          <div className="player-status" role="status">
            <span className="spinner" aria-hidden="true" />
            Preparing subtitles… this reads the video once and can take a few minutes.
          </div>
        ) : null}

        {mixedContent ? (
          <div className="player-alert" role="alert">
            This link uses http:// on an https page, so the browser will block it. Use an https link.
          </div>
        ) : null}

        {mediaError ? (
          <div className="player-error" role="alert">
            <Icon name="warning" size={28} />
            <p>{mediaError}</p>
            <p className="player-error-hint">MP4 (H.264 + AAC) works best. MKV, HEVC and AC3 usually do not.</p>
          </div>
        ) : null}

        {needsGesture && !mediaError ? (
          <button className="player-gesture" type="button" onClick={() => void unlockPlayback()}>
            <span className="player-gesture-icon" aria-hidden="true">
              <Icon name="play" size={28} />
            </span>
            Tap to join playback
          </button>
        ) : null}

        {ended ? (
          <div className="player-ended">
            <p>That's the end.</p>
            <button className="btn btn-secondary" type="button" onClick={togglePlay}>
              Watch again
            </button>
          </div>
        ) : null}
      </div>

      {preparingAudio || pendingSubtitles.length > 0 ? (
        <div className="player-progress-strip">
          <ExtractionProgress
            progress={extraction}
            error={extractionError}
            onRetry={pendingSubtitles.length > 0 ? retrySubtitle : onRetryAudio}
          />
        </div>
      ) : null}

      <audio
        ref={alternateAudioRef}
        className="alternate-audio"
        aria-hidden="true"
        onError={() => {
          const video = videoRef.current;
          if (video) video.muted = audioPrefsRef.current.muted;
        }}
      />

      <div className="player-controls" role="group" aria-label="Player controls">
        <button
          className="icon-btn"
          type="button"
          onClick={togglePlay}
          aria-label={
            ended
              ? "Replay for everyone"
              : room.status === "playing"
                ? "Pause for everyone"
                : "Play for everyone"
          }
        >
          <Icon name={ended ? "skip" : room.status === "playing" ? "pause" : "play"} />
        </button>

        <span className="player-time">{formatTime(seekValue)}</span>

        <input
          className="range player-seek"
          type="range"
          min={0}
          max={maxDuration || 0}
          step={0.1}
          value={Math.min(seekValue, maxDuration || 0)}
          aria-label="Seek in the video"
          onInput={(event) => setPendingSeek(Number(event.currentTarget.value))}
          onPointerUp={() => {
            if (pendingSeek !== null) {
              void control("seek", pendingSeek);
              setPendingSeek(null);
            }
          }}
          onKeyUp={() => {
            if (pendingSeek !== null) {
              void control("seek", pendingSeek);
              setPendingSeek(null);
            }
          }}
        />

        <span className="player-time player-time-total">{formatTime(maxDuration)}</span>

        <div className="player-volume">
          <button className="icon-btn" type="button" onClick={toggleMute} aria-label={muted ? "Unmute" : "Mute"}>
            <Icon name={muted || volume === 0 ? "mute" : "volume"} />
          </button>
          {!ios ? (
            <input
              className="range player-volume-range"
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              aria-label="Movie volume"
              onInput={(event) => {
                const value = Number(event.currentTarget.value);
                audioPrefsRef.current = { volume: value, muted: value === 0 };
                setVolume(value);
                setMuted(value === 0);
                applyAudioPrefs();
              }}
            />
          ) : null}
        </div>

        <input
          ref={subtitleInputRef}
          type="file"
          accept=".vtt,.srt,text/vtt,application/x-subrip"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void subtitles.loadFile(file);
            event.target.value = "";
          }}
        />
        <div className="player-menu">
          <button
            className={`icon-btn cc${subtitles.enabled ? " is-active" : ""}`}
            type="button"
            aria-haspopup="menu"
            aria-expanded={ccMenuOpen}
            aria-pressed={subtitles.enabled}
            aria-label="Subtitles"
            onClick={() => {
              setCcMenuOpen((value) => !value);
              setAudioMenuOpen(false);
            }}
          >
            <span aria-hidden="true">CC</span>
          </button>
          {ccMenuOpen ? (
            <div className="track-menu" role="menu" aria-label="Subtitles">
              {subtitles.track ? (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={!subtitles.enabled}
                  className={!subtitles.enabled ? "is-active" : undefined}
                  onClick={() => {
                    subtitles.setEnabled(false);
                    setCcMenuOpen(false);
                  }}
                >
                  Off
                </button>
              ) : null}
              {embeddedSubtitles.map((track) => {
                const ready = subtitleReady[track.index];
                const label = mediaTrackLabel(track, "subtitle");
                const pending = pendingSubtitles.includes(track.index);
                return (
                  <button
                    key={track.index}
                    type="button"
                    role="menuitem"
                    disabled={pending}
                    onClick={() => {
                      if (ready?.url) {
                        void subtitles.loadUrl(label, ready.url);
                        setCcMenuOpen(false);
                        return;
                      }
                      requestSubtitleTrack(track.index, label);
                    }}
                  >
                    {label}
                    {pending ? " · extracting…" : ready?.url ? "" : ready?.error ? " · failed" : " · extract"}
                  </button>
                );
              })}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  subtitleInputRef.current?.click();
                  setCcMenuOpen(false);
                }}
              >
                Load subtitle file…
              </button>
              {pendingSubtitles.length > 0 ? (
                <ExtractionProgress
                  progress={extraction}
                  error={extractionError}
                  onRetry={retrySubtitle}
                  compact
                />
              ) : null}
            </div>
          ) : null}
        </div>

        {languageOptions.length > 1 ? (
          <div className="player-menu">
            <button
              className="icon-btn"
              type="button"
              aria-haspopup="menu"
              aria-expanded={audioMenuOpen}
              aria-label="Audio language"
              onClick={() => {
                setAudioMenuOpen((value) => !value);
                setCcMenuOpen(false);
              }}
            >
              <Icon name="language" />
            </button>
            {audioMenuOpen ? (
              <div className="track-menu" role="menu" aria-label="Audio language">
                {languageOptions.map((option) => (
                  <button
                    key={option.key}
                    type="button"
                    role="menuitemradio"
                    aria-checked={option.selected}
                    className={option.selected ? "is-active" : undefined}
                    onClick={option.onSelect}
                  >
                    {option.label}
                  </button>
                ))}
                {preparingAudio ? (
                  <ExtractionProgress
                    progress={extraction}
                    error={extractionError}
                    onRetry={onRetryAudio}
                    compact
                  />
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        <button className="icon-btn" type="button" onClick={toggleFullscreen} aria-label="Toggle fullscreen">
          <Icon name="fullscreen" />
        </button>

        {fullscreen ? (
          <>
            <button
              className="icon-btn"
              type="button"
              onClick={onToggleMic}
              aria-label={micOn ? "Mute microphone" : "Unmute microphone"}
              aria-pressed={micOn}
            >
              <Icon name={micOn ? "mic" : "mic-off"} />
            </button>
            <button
              className="icon-btn"
              type="button"
              onClick={onToggleCam}
              aria-label={camOn ? "Turn camera off" : "Turn camera on"}
              aria-pressed={camOn}
            >
              <Icon name={camOn ? "camera" : "camera-off"} />
            </button>
          </>
        ) : null}
      </div>
    </div>
  );
}
