import { useEffect, useRef } from "react";

export interface ShortcutHandlers {
  togglePlay?: () => void;
  seekBy?: (seconds: number) => void;
  toggleMute?: () => void;
  toggleFullscreen?: () => void;
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

function isNativeSpaceTarget(target: EventTarget | null): boolean {
  return target instanceof HTMLElement && (target.tagName === "BUTTON" || target.tagName === "A");
}

export function useKeyboardShortcuts(handlers: ShortcutHandlers, enabled = true): void {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent): void => {
      if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      // Space on a focused button/link should activate that element, not double-toggle.
      if (event.key === " " && isNativeSpaceTarget(event.target)) return;
      switch (event.key) {
        case " ":
        case "k":
          event.preventDefault();
          ref.current.togglePlay?.();
          break;
        case "ArrowRight":
          event.preventDefault();
          ref.current.seekBy?.(10);
          break;
        case "ArrowLeft":
          event.preventDefault();
          ref.current.seekBy?.(-10);
          break;
        case "m":
        case "M":
          ref.current.toggleMute?.();
          break;
        case "f":
        case "F":
          ref.current.toggleFullscreen?.();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [enabled]);
}
