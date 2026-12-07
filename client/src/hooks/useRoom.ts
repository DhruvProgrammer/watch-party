import { useCallback, useEffect, useRef, useState } from "react";
import { SYNC } from "../../../shared/constants.ts";
import type {
  ChatMessage,
  ControlAck,
  JoinAck,
  MemberInfo,
  Notice,
  RoomState,
  SignalKind,
  SignalMessage,
} from "../../../shared/protocol.ts";
import { ClockSync } from "../lib/clock.ts";
import { createSocket, type AppSocket } from "../lib/socket.ts";
import { getClientId } from "../lib/storage.ts";

export type ConnectionStatus = "connecting" | "online" | "reconnecting" | "offline";
export type SignalHandler = (message: SignalMessage) => void;

export interface RoomController {
  room: RoomState | null;
  members: MemberInfo[];
  chat: ChatMessage[];
  notices: Notice[];
  connection: ConnectionStatus;
  joinError: string | null;
  selfId: string;
  clock: ClockSync;
  subtitleReady: Record<number, { url?: string; error?: string }>;
  audioReady: Record<number, { url?: string; error?: string }>;
  extraction: { percent: number; etaSec: number | null; stalled: boolean } | null;
  extractionError: string | null;
  control: (action: "play" | "pause" | "seek", position?: number) => Promise<ControlAck>;
  setVideo: (url: string) => Promise<ControlAck>;
  reportBufferStart: () => void;
  reportBufferReady: () => void;
  reportBarrierReady: (barrierId: number) => void;
  reportVideoLoaded: (duration: number | null) => void;
  skipBuffer: (targetId: string) => void;
  sendChat: (text: string) => Promise<{ ok: boolean; error?: string }>;
  setMediaState: (micOn: boolean, camOn: boolean) => void;
  sendSignal: (to: string, kind: SignalKind, payload: unknown) => void;
  selectAudioLanguage: (language: string) => void;
  requestSubtitle: (
    trackIndex: number,
  ) => Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }>;
  requestAudio: (
    trackIndex: number,
  ) => Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }>;
  onSignal: (handler: SignalHandler) => () => void;
  leave: () => void;
  dismissNotice: (id: string) => void;
}

export function useRoom(roomId: string, name: string, enabled: boolean): RoomController {
  const socketRef = useRef<AppSocket | null>(null);
  if (!socketRef.current) socketRef.current = createSocket();
  const clockRef = useRef(new ClockSync());
  const roomRef = useRef<RoomState | null>(null);
  const lastVersionRef = useRef(-1);
  const epochRef = useRef<string | null>(null);
  const wantedRef = useRef<{ roomId: string; name: string } | null>(null);
  const joinedSocketIdRef = useRef<string | null>(null);
  const joiningRef = useRef(false);
  const signalHandlersRef = useRef(new Set<SignalHandler>());
  const noticeTimersRef = useRef(new Map<string, number>());
  const clockTimerRef = useRef<number | null>(null);

  const [room, setRoom] = useState<RoomState | null>(null);
  const [members, setMembers] = useState<MemberInfo[]>([]);
  const [chat, setChat] = useState<ChatMessage[]>([]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [connection, setConnection] = useState<ConnectionStatus>("connecting");
  const [joinError, setJoinError] = useState<string | null>(null);
  const [selfId, setSelfId] = useState<string>(() => getClientId());
  const [subtitleReady, setSubtitleReady] = useState<Record<number, { url?: string; error?: string }>>({});
  const [audioReady, setAudioReady] = useState<Record<number, { url?: string; error?: string }>>({});
  const [extraction, setExtraction] = useState<{
    percent: number;
    etaSec: number | null;
    stalled: boolean;
  } | null>(null);
  const [extractionError, setExtractionError] = useState<string | null>(null);

  const applyState = useCallback((next: RoomState, force = false): void => {
    if (!force) {
      if (next.epoch !== epochRef.current) {
        epochRef.current = next.epoch;
        lastVersionRef.current = next.version;
      } else if (next.version <= lastVersionRef.current) {
        return;
      }
    }
    if (roomRef.current?.videoUrl !== next.videoUrl) {
      setExtraction(null);
      setExtractionError(null);
    }
    epochRef.current = next.epoch;
    lastVersionRef.current = next.version;
    roomRef.current = next;
    setRoom(next);
  }, []);

  const dismissNotice = useCallback((id: string): void => {
    setNotices((previous) => previous.filter((notice) => notice.id !== id));
    const timer = noticeTimersRef.current.get(id);
    if (timer !== undefined) window.clearTimeout(timer);
    noticeTimersRef.current.delete(id);
  }, []);

  const pushNotice = useCallback(
    (notice: Notice): void => {
      setNotices((previous) => [...previous.slice(-3), notice]);
      const timer = window.setTimeout(() => {
        setNotices((previous) => previous.filter((entry) => entry.id !== notice.id));
        noticeTimersRef.current.delete(notice.id);
      }, 6000);
      noticeTimersRef.current.set(notice.id, timer);
    },
    [],
  );

  const doJoin = useCallback((): void => {
    const socket = socketRef.current;
    const wanted = wantedRef.current;
    if (!socket || !socket.connected || !wanted || joiningRef.current) return;
    if (joinedSocketIdRef.current === socket.id) return;
    joiningRef.current = true;
    socket.emit(
      "room:join",
      { roomId: wanted.roomId, clientId: getClientId(), name: wanted.name },
      (ack: JoinAck) => {
        joiningRef.current = false;
        if (!ack.ok) {
          setJoinError(ack.error ?? "Could not join this room.");
          joinedSocketIdRef.current = null;
          return;
        }
        setJoinError(null);
        joinedSocketIdRef.current = socket.id ?? null;
        if (ack.serverTime !== undefined) clockRef.current.seedFrom(ack.serverTime);
        if (ack.state) applyState(ack.state, true);
        if (ack.members) setMembers(ack.members);
        if (ack.chat) setChat(ack.chat);
        if (ack.memberId) setSelfId(ack.memberId);
        else if (ack.clientId) setSelfId(ack.clientId);
      },
    );
  }, [applyState]);

  useEffect(() => {
    const socket = socketRef.current!;
    const onConnect = (): void => {
      joiningRef.current = false;
      setConnection("online");
      doJoin();
      const ping = (): void => {
        socket.emit("clock:ping", Date.now());
      };
      ping();
      if (clockTimerRef.current !== null) window.clearInterval(clockTimerRef.current);
      clockTimerRef.current = window.setInterval(ping, SYNC.clockSyncIntervalMs);
    };
    const onDisconnect = (reason: string): void => {
      joiningRef.current = false;
      joinedSocketIdRef.current = null;
      setConnection(reason === "io server disconnect" ? "offline" : "reconnecting");
      if (clockTimerRef.current !== null) {
        window.clearInterval(clockTimerRef.current);
        clockTimerRef.current = null;
      }
    };
    const onConnectError = (): void => setConnection("offline");
    const onState = (state: RoomState): void => applyState(state);
    const onMembers = (next: MemberInfo[]): void => setMembers(next);
    const onChat = (message: ChatMessage): void =>
      setChat((previous) => [...previous.slice(-199), message]);
    const onChatHistory = (messages: ChatMessage[]): void => setChat(messages);
    const onNotice = (notice: Notice): void => pushNotice(notice);
    const onPong = (t0: number, serverTime: number): void =>
      clockRef.current.addSample({ t0, serverTime, t1: Date.now() });
    const onSignal = (message: SignalMessage): void => {
      for (const handler of signalHandlersRef.current) handler(message);
    };
    const onSubtitleReady = (payload: { trackIndex: number; url?: string; error?: string }): void => {
      setSubtitleReady((previous) => ({
        ...previous,
        [payload.trackIndex]: { url: payload.url, error: payload.error },
      }));
      setExtraction(null);
      if (payload.error) setExtractionError(payload.error);
    };
    const onAudioReady = (payload: { trackIndex: number; url?: string; error?: string }): void => {
      setAudioReady((previous) => ({
        ...previous,
        [payload.trackIndex]: { url: payload.url, error: payload.error },
      }));
      setExtraction(null);
      if (payload.error) setExtractionError(payload.error);
    };
    const onTracksProgress = (payload: { percent: number; etaSec: number | null; stalled?: boolean }): void => {
      setExtraction({ percent: payload.percent, etaSec: payload.etaSec, stalled: Boolean(payload.stalled) });
      setExtractionError(null);
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);
    socket.on("room:state", onState);
    socket.on("room:members", onMembers);
    socket.on("room:chat", onChat);
    socket.on("room:chatHistory", onChatHistory);
    socket.on("room:notice", onNotice);
    socket.on("clock:pong", onPong);
    socket.on("signal", onSignal);
    socket.on("subtitle:ready", onSubtitleReady);
    socket.on("audio:ready", onAudioReady);
    socket.on("tracks:progress", onTracksProgress);

    return () => {
      socket.off("connect", onConnect);
      socket.off("disconnect", onDisconnect);
      socket.off("connect_error", onConnectError);
      socket.off("room:state", onState);
      socket.off("room:members", onMembers);
      socket.off("room:chat", onChat);
      socket.off("room:chatHistory", onChatHistory);
      socket.off("room:notice", onNotice);
      socket.off("clock:pong", onPong);
      socket.off("signal", onSignal);
      socket.off("subtitle:ready", onSubtitleReady);
      socket.off("audio:ready", onAudioReady);
      socket.off("tracks:progress", onTracksProgress);
      if (clockTimerRef.current !== null) window.clearInterval(clockTimerRef.current);
      for (const timer of noticeTimersRef.current.values()) window.clearTimeout(timer);
      noticeTimersRef.current.clear();
      socket.disconnect();
    };
  }, [applyState, doJoin, pushNotice]);

  useEffect(() => {
    if (!enabled) return;
    wantedRef.current = { roomId, name };
    const socket = socketRef.current!;
    if (socket.connected) doJoin();
    else {
      setConnection("connecting");
      socket.connect();
    }
  }, [enabled, roomId, name, doJoin]);

  const control = useCallback(
    async (action: "play" | "pause" | "seek", position?: number): Promise<ControlAck> => {
      const socket = socketRef.current;
      const current = roomRef.current;
      if (!socket?.connected || !current) return { ok: false, error: "Not connected." };
      const emit = (version: number): Promise<ControlAck> =>
        new Promise<ControlAck>((resolve) => {
          socket.emit("control", { action, position, version }, resolve);
        });
      const first = await emit(current.version);
      // A concurrent change can make our version stale; retry once with the
      // authoritative version instead of silently dropping the click.
      if (!first.ok && first.code === "STALE_VERSION" && first.state) {
        applyState(first.state, true);
        return emit(first.state.version);
      }
      return first;
    },
    [applyState],
  );

  const setVideo = useCallback(
    async (url: string): Promise<ControlAck> => {
      const socket = socketRef.current;
      const current = roomRef.current;
      if (!socket?.connected || !current) return { ok: false, error: "Not connected." };
      return new Promise<ControlAck>((resolve) => {
        socket.emit("video:set", { url, version: current.version }, (ack: ControlAck) => {
          if (!ack.ok && ack.state) applyState(ack.state, true);
          resolve(ack);
        });
      });
    },
    [applyState],
  );

  const sendChat = useCallback(async (text: string): Promise<{ ok: boolean; error?: string }> => {
    const socket = socketRef.current;
    if (!socket?.connected) return { ok: false, error: "Not connected." };
    return new Promise((resolve) => socket.emit("chat:send", { text }, resolve));
  }, []);

  const reportBufferStart = useCallback((): void => {
    socketRef.current?.emit("buffer:start");
  }, []);
  const reportBufferReady = useCallback((): void => {
    socketRef.current?.emit("buffer:ready");
  }, []);
  const reportBarrierReady = useCallback((barrierId: number): void => {
    socketRef.current?.emit("barrier:ready", { barrierId });
  }, []);
  const reportVideoLoaded = useCallback((duration: number | null): void => {
    socketRef.current?.emit("video:loaded", { duration });
  }, []);
  const skipBuffer = useCallback((targetId: string): void => {
    socketRef.current?.emit("buffer:skip", { targetId });
  }, []);
  const setMediaState = useCallback((micOn: boolean, camOn: boolean): void => {
    socketRef.current?.emit("media:state", { micOn, camOn });
  }, []);
  const sendSignal = useCallback((to: string, kind: SignalKind, payload: unknown): void => {
    socketRef.current?.emit("signal", { to, kind, payload });
  }, []);
  const selectAudioLanguage = useCallback((language: string): void => {
    socketRef.current?.emit("audio:select", { language });
  }, []);
  const requestSubtitle = useCallback(
    (trackIndex: number): Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }> => {
      const socket = socketRef.current;
      if (!socket?.connected) return Promise.resolve({ ok: false, error: "Not connected." });
      return new Promise((resolve) => socket.emit("subtitle:extract", { trackIndex }, resolve));
    },
    [],
  );
  const requestAudio = useCallback(
    (trackIndex: number): Promise<{ ok: boolean; status?: "preparing" | "ready"; url?: string; error?: string }> => {
      const socket = socketRef.current;
      if (!socket?.connected) return Promise.resolve({ ok: false, error: "Not connected." });
      return new Promise((resolve) => socket.emit("audio:extract", { trackIndex }, resolve));
    },
    [],
  );
  const onSignal = useCallback((handler: SignalHandler): (() => void) => {
    signalHandlersRef.current.add(handler);
    return () => signalHandlersRef.current.delete(handler);
  }, []);
  const leave = useCallback((): void => {
    const socket = socketRef.current;
    if (!socket) return;
    socket.emit("room:leave");
    socket.disconnect();
  }, []);

  return {
    room,
    members,
    chat,
    notices,
    connection,
    joinError,
    selfId,
    clock: clockRef.current,
    subtitleReady,
    audioReady,
    extraction,
    extractionError,
    control,
    setVideo,
    reportBufferStart,
    reportBufferReady,
    reportBarrierReady,
    reportVideoLoaded,
    skipBuffer,
    sendChat,
    setMediaState,
    sendSignal,
    selectAudioLanguage,
    requestSubtitle,
    requestAudio,
    onSignal,
    leave,
    dismissNotice,
  };
}
