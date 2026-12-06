import type { Notice } from "../../../shared/protocol.ts";
import { Icon } from "./Icon.tsx";

export function Toasts({ notices, dismiss }: { notices: Notice[]; dismiss: (id: string) => void }) {
  return (
    <div className="toasts" aria-live="polite" aria-atomic="false">
      {notices.map((notice) => (
        <div className={`toast toast-${notice.level}`} key={notice.id}>
          <span>{notice.text}</span>
          <button
            className="icon-btn icon-btn-small"
            type="button"
            onClick={() => dismiss(notice.id)}
            aria-label="Dismiss notification"
          >
            <Icon name="close" size={16} />
          </button>
        </div>
      ))}
    </div>
  );
}
