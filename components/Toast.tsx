"use client";

/**
 * Toasts: `const { showToast } = useToast(); showToast("Saved", "success")`.
 *
 * The house toast, the same card in every Minty app (minty-web's
 * components/ui/Toast.tsx is the reference): a white card, a bold type label
 * (Success / Error / Warning / Information), the message in grey and a close
 * button, stacked at the top-right just under the page's header (2026-12-25: on it, they covered the
 * company's name and the menu; `stackTop`). No per-type colour or icon by decision -
 * the label carries the type. Auto-dismisses after 4s; errors are role=alert.
 *
 * `showProgress({ label, message, done, total })` (2026-12-24, a bulk publish in the background): the
 * same card with a bar, first in the stack, until `showProgress(null)`. It never times out; its ×
 * tucks it into a small pill at the top of the stack ("Publishing 1/3") that opens it again.
 */

import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { trackErrorToast } from "@minty/shared/tracker";
import { moduleOffReason } from "@/lib/moduleOff";

export type ToastType = "success" | "error" | "warning" | "info";

const LABEL: Record<ToastType, string> = {
  success: "Success",
  error: "Error",
  warning: "Warning",
  info: "Information",
};

const DEFAULT_DURATION_MS = 4000;

/** The stack's gap under the header, and the least distance from the window's top. */
const UNDER_HEADER_PX = 8;
const EDGE_PX = 16;

/** Where the stack starts: just under the page's header while it shows, else 16px from the top. The
 * header's height changes (a phone puts the status on its own line), so it is measured, on every
 * render of the provider (a toast raised) and on scroll and resize. */
function stackTop(): number {
  const header = document.querySelector("header");
  const bottom = header ? header.getBoundingClientRect().bottom : 0;
  return Math.max(EDGE_PX, Math.round(bottom) + UNDER_HEADER_PX);
}
function subscribeToLayout(onChange: () => void): () => void {
  window.addEventListener("scroll", onChange, { passive: true });
  window.addEventListener("resize", onChange);
  return () => {
    window.removeEventListener("scroll", onChange);
    window.removeEventListener("resize", onChange);
  };
}
const serverTop = () => EDGE_PX;

type ToastItem = {
  id: number;
  message: string;
  type: ToastType;
};

export type ToastProgress = { label: string; done: number; total: number };

type ToastContextValue = {
  /** Show, move or (null) end the progress card. */
  showProgress: (progress: ToastProgress | null) => void;
  /** Show a toast. `type` defaults to "success". Returns the toast id. */
  showToast: (message: string, type?: ToastType) => number;
  /** Dismiss a specific toast early (optional). */
  dismissToast: (id: number) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within <ToastProvider>");
  }
  return ctx;
}

const noSubscribe = () => () => {};
const clientTrue = () => true;
const serverFalse = () => false;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  // The portal needs document.body, which only exists on the client.
  const mounted = useSyncExternalStore(noSubscribe, clientTrue, serverFalse);
  const top = useSyncExternalStore(subscribeToLayout, stackTop, serverTop);
  const idRef = useRef(0);
  const [progress, setProgress] = useState<ToastProgress | null>(null);
  const [progressTucked, setProgressTucked] = useState(false);

  const showProgress = useCallback((next: ToastProgress | null) => {
    setProgress(next);
    if (next === null) setProgressTucked(false);
  }, []);

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const showToast = useCallback(
    (message: string, type: ToastType = "success") => {
      const id = (idRef.current += 1);
      // Payment Request went off mid-session: ModuleOffDialog says so once - no error toast per action.
      if (type === "error" && moduleOffReason() !== null) return id;
      // An error toast is an `error_shown` usage record, named by the call that failed just
      // before it (ui_event, 2026-12-22).
      if (type === "error") trackErrorToast();
      setToasts((prev) => [...prev, { id, message, type }]);
      window.setTimeout(() => dismissToast(id), DEFAULT_DURATION_MS);
      return id;
    },
    [dismissToast],
  );

  const value = useMemo<ToastContextValue>(
    () => ({ showToast, dismissToast, showProgress }),
    [showToast, dismissToast, showProgress],
  );

  return (
    <ToastContext.Provider value={value}>
      {children}
      {mounted
        ? createPortal(
            <div
              className="pointer-events-none fixed right-4 z-[500] flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-2"
              style={{ top }}
              aria-live="polite"
              aria-atomic="false"
            >
              {progress ? (
                <ProgressCard
                  progress={progress}
                  tucked={progressTucked}
                  onTuck={setProgressTucked}
                />
              ) : null}
              {toasts.map((t) => (
                <ToastCard key={t.id} item={t} onClose={() => dismissToast(t.id)} />
              ))}
            </div>,
            document.body,
          )
        : null}
    </ToastContext.Provider>
  );
}

function ToastCard({ item, onClose }: { item: ToastItem; onClose: () => void }) {
  return (
    <div
      role={item.type === "error" ? "alert" : "status"}
      data-toast-type={item.type}
      className="pointer-events-auto flex items-start gap-3 rounded border border-border-default bg-surface-card p-3 text-sm text-text-primary shadow"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{LABEL[item.type] ?? LABEL.success}</p>
        <p className="whitespace-pre-line break-words text-text-muted">{item.message}</p>
      </div>
      <button
        type="button"
        onClick={onClose}
        aria-label="Dismiss"
        className="cursor-pointer text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
      >
        ×
      </button>
    </div>
  );
}

function ProgressCard({
  progress,
  tucked,
  onTuck,
}: {
  progress: ToastProgress;
  tucked: boolean;
  onTuck: (tucked: boolean) => void;
}) {
  const total = Math.max(progress.total, 1);
  const done = Math.min(Math.max(progress.done, 0), total);
  const count = `${done} of ${total} done`;
  const width = `${Math.round((done / total) * 100)}%`;
  if (tucked) {
    return (
      <button
        type="button"
        onClick={() => onTuck(false)}
        aria-label={`${progress.label}, ${count}. Show progress`}
        data-toast-type="progress-tucked"
        className="pointer-events-auto flex cursor-pointer flex-col gap-1 self-end rounded-full border border-border-default bg-surface-card px-3 py-1.5 text-xs font-semibold text-text-primary shadow focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
      >
        <span className="tabular-nums">
          Publishing {done}/{total}
        </span>
        <span className="h-1 w-full overflow-hidden rounded-full bg-surface-sunk" aria-hidden>
          <span
            className="block h-1 rounded-full bg-action-primary transition-all duration-500 ease-out"
            style={{ width }}
          />
        </span>
      </button>
    );
  }
  return (
    <div
      role="status"
      data-toast-type="progress"
      className="pointer-events-auto flex items-start gap-3 rounded border border-border-default bg-surface-card p-3 text-sm text-text-primary shadow"
    >
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{progress.label}</p>
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-surface-sunk"
          role="progressbar"
          aria-label={progress.label}
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-valuetext={count}
        >
          <div
            className="h-1.5 rounded-full bg-action-primary transition-all duration-500 ease-out"
            style={{ width }}
          />
        </div>
        <p className="mt-1 text-xs text-text-muted tabular-nums">{count}</p>
      </div>
      <button
        type="button"
        onClick={() => onTuck(true)}
        aria-label="Tuck away"
        className="cursor-pointer text-text-muted hover:text-text-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-border-focus"
      >
        ×
      </button>
    </div>
  );
}
