"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from "lucide-react";
import { cn } from "@/lib/utils";

// A tiny, dependency-free toast system in the hand-rolled-component ethos of this
// codebase (cf. notifications-bell / place-combobox). A module-level store holds
// the active toasts; any module can fire one via the imperative `toast` API
// without a React context, and a single <Toaster/> (mounted once in the root
// layout, so it covers every route incl. the AuthGate-less /accept-invite)
// subscribes via useSyncExternalStore.

export type ToastVariant = "success" | "error" | "warning" | "info" | "loading";

export type ToastOptions = {
  /** Stable id — pass the id returned by a prior toast() to REPLACE it in place
   *  (e.g. turn a loading toast into a success/error one). */
  id?: number;
  description?: string;
  /** Auto-dismiss after N ms. 0 keeps it until replaced/dismissed (loading default). */
  duration?: number;
};

export type ToastRecord = {
  id: number;
  variant: ToastVariant;
  message: string;
  description?: string;
  duration: number;
};

const DEFAULT_DURATION: Record<ToastVariant, number> = {
  success: 3500,
  info: 4000,
  warning: 5000,
  error: 6000,
  loading: 0,
};

let activeToasts: ToastRecord[] = [];
const listeners = new Set<() => void>();
let nextId = 1;

// Stable empty reference for the server snapshot so SSR/hydration never differs.
const SERVER_SNAPSHOT: ToastRecord[] = [];

function emit() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): ToastRecord[] {
  return activeToasts;
}

function push(variant: ToastVariant, message: string, options?: ToastOptions): number {
  const id = options?.id ?? nextId++;
  const record: ToastRecord = {
    id,
    variant,
    message,
    description: options?.description,
    duration: options?.duration ?? DEFAULT_DURATION[variant],
  };
  const exists = activeToasts.some((toastRecord) => toastRecord.id === id);
  activeToasts = exists
    ? activeToasts.map((toastRecord) => (toastRecord.id === id ? record : toastRecord))
    : [...activeToasts, record];
  emit();
  return id;
}

function dismiss(id: number): void {
  const next = activeToasts.filter((toastRecord) => toastRecord.id !== id);
  if (next.length !== activeToasts.length) {
    activeToasts = next;
    emit();
  }
}

/** Imperative toast API. Each call returns the toast id (pass it back as `id` to
 *  replace the same toast — useful for loading -> success/error transitions). */
export const toast = {
  success: (message: string, options?: ToastOptions) => push("success", message, options),
  error: (message: string, options?: ToastOptions) => push("error", message, options),
  warning: (message: string, options?: ToastOptions) => push("warning", message, options),
  info: (message: string, options?: ToastOptions) => push("info", message, options),
  loading: (message: string, options?: ToastOptions) => push("loading", message, options),
  dismiss,
};

// --- rendering --------------------------------------------------------------

// Static class strings (no dynamic interpolation) so Tailwind's scanner keeps them.
const VARIANT_STYLE: Record<
  ToastVariant,
  { Icon: typeof CheckCircle2; accent: string; iconClass: string }
> = {
  success: { Icon: CheckCircle2, accent: "border-l-[#15a34a]", iconClass: "text-[#15a34a]" },
  error: { Icon: XCircle, accent: "border-l-[#ff3b30]", iconClass: "text-[#ff3b30]" },
  warning: { Icon: AlertTriangle, accent: "border-l-[#d97706]", iconClass: "text-[#d97706]" },
  info: { Icon: Info, accent: "border-l-[#2563eb]", iconClass: "text-[#2563eb]" },
  loading: { Icon: Loader2, accent: "border-l-[var(--apple-border)]", iconClass: "text-muted-foreground" },
};

function ToastItem({ toast: record }: { toast: ToastRecord }) {
  const { Icon, accent, iconClass } = VARIANT_STYLE[record.variant];
  // Keep the timer pinned to the latest record so a replace() (loading -> success)
  // restarts the auto-dismiss with the new duration without leaking the old timer.
  const recordRef = useRef(record);
  recordRef.current = record;

  useEffect(() => {
    if (!record.duration) return;
    const handle = setTimeout(() => dismiss(record.id), record.duration);
    return () => clearTimeout(handle);
  }, [record.id, record.duration, record.variant, record.message]);

  return (
    <div
      role="status"
      className={cn(
        "pointer-events-auto flex w-full items-start gap-3 rounded-xl border border-l-4 bg-popover px-4 py-3 text-popover-foreground shadow-lg",
        accent
      )}
      style={{ animation: "sf-riseIn 0.28s cubic-bezier(0.2,0.7,0.2,1) both" }}
    >
      <Icon
        className={cn("mt-0.5 h-4 w-4 shrink-0", iconClass, record.variant === "loading" && "animate-spin")}
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium leading-snug">{record.message}</p>
        {record.description && (
          <p className="mt-0.5 text-xs text-muted-foreground">{record.description}</p>
        )}
      </div>
      <button
        type="button"
        onClick={() => dismiss(record.id)}
        className="-mr-1 -mt-0.5 rounded-md p-0.5 text-muted-foreground transition-colors hover:text-foreground"
        aria-label="Dismiss notification"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function Toaster() {
  const toasts = useSyncExternalStore(subscribe, getSnapshot, () => SERVER_SNAPSHOT);
  // Avoid rendering anything (and any hydration mismatch) until mounted client-side.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted || toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-0 z-[100] flex flex-col items-end gap-2 p-4 sm:max-w-sm sm:left-auto sm:right-0"
      aria-live="polite"
    >
      {toasts.map((record) => (
        <ToastItem key={record.id} toast={record} />
      ))}
    </div>
  );
}
