import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, CheckCheck, CreditCard, ShieldAlert, UserPlus } from 'lucide-react';

export interface AdminAlertItem {
  id: string;
  kind: 'pending_account' | 'security_event' | 'billing';
  title: string;
  detail: string;
  created_at: string;
  read: boolean;
}

interface NotificationBellProps {
  token: string;
  /** Opens the screen where the alert can be handled (the Admin Panel). */
  onOpenItem: (item: AdminAlertItem) => void;
}

function timeAgo(iso: string): string {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  const min = Math.floor(ms / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min}m ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

/** The administrator's alerts: a bell in the top bar with a dropdown list. */
export function NotificationBell({ token, onOpenItem }: NotificationBellProps) {
  const [items, setItems] = useState<AdminAlertItem[]>([]);
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const unread = items.filter((i) => !i.read).length;

  const authHeaders = useCallback(
    (json = false): Record<string, string> => ({
      Authorization: `Bearer ${token}`,
      'X-Requested-With': 'ReturnsFraudConsole',
      ...(json ? { 'Content-Type': 'application/json' } : {}),
    }),
    [token]
  );

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/alerts', { headers: authHeaders() });
      if (!res.ok) return;
      const data = (await res.json()) as { items?: AdminAlertItem[] };
      setItems(Array.isArray(data.items) ? data.items : []);
    } catch {
      // Ignore: the list simply stays as it was.
    }
  }, [authHeaders]);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), 60_000);
    return () => window.clearInterval(timer);
  }, [load]);

  // Close on a click outside or on Escape.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const markRead = useCallback(
    async (body: { ids: string[] } | { all: true }) => {
      // Show it as read at once; the server saves it.
      setItems((prev) =>
        prev.map((i) => ('all' in body || body.ids.includes(i.id) ? { ...i, read: true } : i))
      );
      try {
        await fetch('/api/auth/alerts/read', {
          method: 'POST',
          headers: authHeaders(true),
          body: JSON.stringify(body),
        });
      } catch {
        // Ignore: the next refresh shows the saved state.
      }
    },
    [authHeaders]
  );

  const openItem = (item: AdminAlertItem) => {
    if (!item.read) void markRead({ ids: [item.id] });
    setOpen(false);
    onOpenItem(item);
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        type="button"
        onClick={() => {
          setOpen((v) => !v);
          if (!open) void load();
        }}
        title={unread > 0 ? `${unread} unread notification(s)` : 'Notifications'}
        aria-label={`Notifications: ${unread} unread`}
        aria-haspopup="true"
        aria-expanded={open}
        className={`relative h-7 w-7 inline-flex items-center justify-center bg-neutral-950 border rounded-md cursor-pointer transition-colors ${
          open ? 'text-white border-neutral-600' : 'text-neutral-400 border-neutral-800 hover:text-white hover:border-neutral-600'
        }`}
      >
        <Bell size={13} />
        {unread > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[16px] h-4 px-1 text-[9px] font-semibold leading-4 text-white bg-pink-600 rounded-full text-center">
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div
          role="menu"
          className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] bg-neutral-950 border border-neutral-800 rounded-lg shadow-2xl shadow-black/60 overflow-hidden z-50"
        >
          <div className="flex items-center justify-between px-3 py-2.5 border-b border-neutral-800">
            <div className="text-xs font-semibold text-white">
              Notifications
              {unread > 0 && <span className="ml-1.5 text-[11px] font-normal text-neutral-500">{unread} unread</span>}
            </div>
            <button
              type="button"
              onClick={() => void markRead({ all: true })}
              disabled={unread === 0}
              className="inline-flex items-center gap-1 text-[11px] text-pink-400 hover:text-pink-300 disabled:text-neutral-600 disabled:cursor-default cursor-pointer"
            >
              <CheckCheck size={12} aria-hidden="true" />
              Mark all as read
            </button>
          </div>

          <div className="max-h-96 overflow-y-auto">
            {items.length === 0 ? (
              <div className="px-3 py-8 text-center text-xs text-neutral-500">No notifications</div>
            ) : (
              items.map((item) => {
                const Icon = item.kind === 'pending_account' ? UserPlus : item.kind === 'billing' ? CreditCard : ShieldAlert;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    onClick={() => openItem(item)}
                    className={`w-full text-left flex gap-2.5 px-3 py-2.5 border-b border-neutral-900 last:border-b-0 cursor-pointer transition-colors ${
                      item.read ? 'hover:bg-neutral-900/60' : 'bg-pink-500/[0.04] hover:bg-neutral-900'
                    }`}
                  >
                    <Icon
                      size={14}
                      aria-hidden="true"
                      className={`mt-0.5 shrink-0 ${item.read ? 'text-neutral-600' : 'text-pink-400'}`}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-center justify-between gap-2">
                        <span className={`text-xs truncate ${item.read ? 'text-neutral-400' : 'text-white font-medium'}`}>
                          {item.title}
                        </span>
                        <span className="text-[10px] text-neutral-600 shrink-0">{timeAgo(item.created_at)}</span>
                      </span>
                      <span className={`block text-[11px] leading-snug mt-0.5 line-clamp-2 ${item.read ? 'text-neutral-600' : 'text-neutral-400'}`}>
                        {item.detail}
                      </span>
                    </span>
                    {!item.read && <span aria-label="Unread" className="mt-1.5 w-1.5 h-1.5 rounded-full bg-pink-500 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
