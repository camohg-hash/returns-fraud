import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { ReactElement } from 'react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

/**
 * App-wide toast notifications, shown at the top right.
 *   toast.success('Saved'), toast.error('Could not save'), toast.info(...), toast.warning(...)
 * No provider is needed: <Toaster /> is mounted once in main.tsx, and anything can call toast.*.
 */
export type ToastKind = 'success' | 'error' | 'info' | 'warning';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

const MAX_VISIBLE = 5;
// 0 = stays until the person closes it or the problem is fixed (UX-01). Errors never disappear on their own.
const DURATION_MS: Record<ToastKind, number> = { success: 6000, info: 5000, warning: 8000, error: 0 };

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const timers = new Map<number, number>();

function emit() {
  for (const l of listeners) l();
}

function dismiss(id: number) {
  const t = timers.get(id);
  if (t !== undefined) window.clearTimeout(t);
  timers.delete(id);
  items = items.filter((i) => i.id !== id);
  emit();
}

function show(kind: ToastKind, message: string) {
  const text = String(message ?? '').trim().slice(0, 300);
  if (!text || typeof window === 'undefined') return;
  // The same message twice in a row only restarts the timer of the one already on screen.
  const existing = items.find((i) => i.kind === kind && i.message === text);
  if (existing) {
    const t = timers.get(existing.id);
    if (t !== undefined) window.clearTimeout(t);
    if (DURATION_MS[kind] > 0) timers.set(existing.id, window.setTimeout(() => dismiss(existing.id), DURATION_MS[kind]));
    return;
  }
  const id = nextId++;
  items = [...items, { id, kind, message: text }].slice(-MAX_VISIBLE);
  if (DURATION_MS[kind] > 0) timers.set(id, window.setTimeout(() => dismiss(id), DURATION_MS[kind]));
  emit();
}

/** Closes a toast with exactly this text (used when the problem it reported is fixed). */
function dismissMessage(kind: ToastKind, message: string) {
  const text = String(message ?? '').trim().slice(0, 300);
  const found = items.find((i) => i.kind === kind && i.message === text);
  if (found) dismiss(found.id);
}

export const toast = {
  success: (message: string) => show('success', message),
  error: (message: string) => show('error', message),
  info: (message: string) => show('info', message),
  warning: (message: string) => show('warning', message),
};

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const STYLES: Record<ToastKind, { box: string; icon: ReactElement }> = {
  success: {
    box: 'border-neutral-200 border-l-emerald-600',
    icon: <CheckCircle2 size={16} className="text-emerald-600 shrink-0 mt-0.5" aria-hidden="true" />,
  },
  error: {
    box: 'border-neutral-200 border-l-red-600',
    icon: <XCircle size={16} className="text-red-600 shrink-0 mt-0.5" aria-hidden="true" />,
  },
  warning: {
    box: 'border-neutral-200 border-l-amber-500',
    icon: <AlertTriangle size={16} className="text-amber-500 shrink-0 mt-0.5" aria-hidden="true" />,
  },
  info: {
    box: 'border-neutral-200 border-l-sky-600',
    icon: <Info size={16} className="text-sky-600 shrink-0 mt-0.5" aria-hidden="true" />,
  },
};

export function Toaster() {
  const current = useSyncExternalStore(
    subscribe,
    () => items,
    () => items
  );
  return (
    <div
      className="fixed top-4 right-4 z-[100] flex flex-col gap-2 w-[min(22rem,calc(100vw-2rem))] pointer-events-none"
      aria-live="polite"
      aria-atomic="false"
    >
      {current.map((t) => (
        <div
          key={t.id}
          role={t.kind === 'error' ? 'alert' : 'status'}
          className={`toast-enter pointer-events-auto flex items-start gap-2.5 px-3.5 py-3 text-xs font-medium text-neutral-900 bg-white border border-l-4 rounded-md shadow-xl ${STYLES[t.kind].box}`}
        >
          {STYLES[t.kind].icon}
          <p className="flex-1 leading-snug break-words">{t.message}</p>
          <button
            type="button"
            onClick={() => dismiss(t.id)}
            aria-label="Dismiss notification"
            className="text-neutral-400 hover:text-neutral-900 cursor-pointer shrink-0"
          >
            <X size={13} />
          </button>
        </div>
      ))}
    </div>
  );
}

/** Shows a toast each time `message` becomes a new non-empty text. Call it next to the state that holds the message. */
export function useToast(message: string | null | undefined, kind: ToastKind) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    if (message && message !== last.current) show(kind, message);
    // The problem is gone (the message was cleared): close its error toast too.
    if (!message && last.current && kind === 'error') dismissMessage(kind, last.current);
    last.current = message || null;
  }, [message, kind]);
}
