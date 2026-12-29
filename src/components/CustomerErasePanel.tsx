import { useState } from 'react';
import { Eraser, Search } from 'lucide-react';
import type { MerchantTenant } from '../engine/tenants';

/**
 * PRIVACY-01: erase one customer's personal data when they ask (GDPR / CCPA).
 * First "Check" shows what would change; then the email is typed again to erase.
 */
interface CustomerErasePanelProps {
  authToken: string | null;
  tenants: MerchantTenant[];
}

interface EraseResult {
  dry_run: boolean;
  reference: string;
  shop: string | null;
  found: Record<string, number>;
  total: number;
}

const LABELS: Record<string, string> = {
  decisions: 'Scored returns (decisions)',
  return_events: 'Incoming return events',
  events: 'Incoming return events',
  webhook_logs: 'Webhook logs',
  return_notes: 'Analyst notes',
  notes: 'Analyst notes',
  workspace_items: 'Saved queue items and reviews',
  saved_items: 'Saved queue items and reviews',
  customer_history: 'Customer history (repeat-return checks)',
  routed_alerts: 'Abuse alerts',
  alerts: 'Abuse alerts',
  alert_deliveries: 'Deny alert deliveries',
  sandbox_violations: 'Blocked requests',
  blocked_requests: 'Blocked requests',
  warehouse_updates: 'Warehouse updates',
  evidence_images: 'Evidence image details',
  retry_answers: 'Stored retry answers (deleted)',
};

export function CustomerErasePanel({ authToken, tenants }: CustomerErasePanelProps) {
  const [email, setEmail] = useState('');
  const [shopId, setShopId] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<EraseResult | null>(null);
  const [done, setDone] = useState<EraseResult | null>(null);

  const call = async (dryRun: boolean) => {
    if (!authToken) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/admin/customer-erase', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${authToken}`,
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({ email: email.trim(), shopId: shopId || undefined, dryRun, confirm: dryRun ? undefined : confirm.trim() }),
      });
      const data = (await res.json().catch(() => ({}))) as Partial<EraseResult> & { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? 'The request did not work.');
      const result = data as EraseResult;
      if (dryRun) {
        setPreview(result);
        setDone(null);
      } else {
        setDone(result);
        setPreview(null);
        setConfirm('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request did not work.');
    } finally {
      setBusy(false);
    }
  };

  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const confirmOk = confirm.trim().toLowerCase() === email.trim().toLowerCase() && emailOk;
  const rows = (r: EraseResult) => Object.entries(r.found).filter(([, n]) => n > 0);

  return (
    <section className="mt-6 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
      <div className="px-5 py-3.5 border-b border-neutral-800">
        <h3 className="font-display text-sm font-semibold text-white flex items-center gap-2">
          <Eraser size={14} className="text-pink-500" aria-hidden="true" />
          Erase customer data (privacy request)
        </h3>
        <p className="mt-1 text-xs text-neutral-400">
          When a shopper asks a shop to delete their data (GDPR, CCPA), enter their email. Their name, email, phone,
          address, device and customer ID are replaced everywhere. Scores, reasons, decisions and totals stay, so the
          fraud figures do not change. This cannot be undone.
        </p>
      </div>

      <div className="p-5 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="block text-xs text-neutral-400">
            Customer email
            <input
              type="email"
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
                setPreview(null);
                setDone(null);
              }}
              maxLength={254}
              placeholder="shopper@example.com"
              className="mt-1 w-full bg-black border border-neutral-800 rounded-md px-2.5 py-1.5 text-xs text-neutral-200 placeholder:text-neutral-600 focus:outline-none focus:border-neutral-600"
            />
          </label>
          <label className="block text-xs text-neutral-400">
            Shop
            <select
              value={shopId}
              onChange={(e) => {
                setShopId(e.target.value);
                setPreview(null);
                setDone(null);
              }}
              className="mt-1 w-full bg-black border border-neutral-800 rounded-md px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-neutral-600"
            >
              <option value="">Every shop</option>
              {tenants.map((t) => (
                <option key={t.merchantId} value={t.merchantId}>
                  {t.name} ({t.merchantId})
                </option>
              ))}
            </select>
          </label>
        </div>

        <button
          type="button"
          disabled={busy || !emailOk}
          onClick={() => void call(true)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 disabled:opacity-40 cursor-pointer"
        >
          <Search size={12} aria-hidden="true" />
          {busy && !preview ? 'Checking…' : 'Check what would be erased'}
        </button>

        {error && <p className="text-xs text-red-400" role="alert">{error}</p>}

        {preview && (
          <div className="border border-neutral-800 rounded-md p-3 space-y-3">
            {preview.total === 0 ? (
              <p className="text-xs text-neutral-300">No stored data mentions this email{preview.shop ? ' in this shop' : ''}.</p>
            ) : (
              <>
                <p className="text-xs text-neutral-300">
                  Found <span className="font-semibold text-white">{preview.total}</span> stored records
                  {preview.shop ? ` in shop ${preview.shop}` : ' across every shop'}:
                </p>
                <ul className="text-xs text-neutral-400 space-y-0.5">
                  {rows(preview).map(([k, n]) => (
                    <li key={k}>
                      {LABELS[k] ?? k}: <span className="font-mono text-neutral-200">{n}</span>
                    </li>
                  ))}
                </ul>
                <label className="block text-xs text-neutral-400">
                  Type the email again to confirm
                  <input
                    type="email"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    maxLength={254}
                    autoComplete="off"
                    className="mt-1 w-full bg-black border border-neutral-800 rounded-md px-2.5 py-1.5 text-xs text-neutral-200 focus:outline-none focus:border-neutral-600"
                  />
                </label>
                <button
                  type="button"
                  disabled={busy || !confirmOk}
                  onClick={() => void call(false)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-red-600 rounded-md hover:bg-red-500 disabled:opacity-40 cursor-pointer"
                >
                  <Eraser size={12} aria-hidden="true" />
                  {busy ? 'Erasing…' : 'Erase permanently'}
                </button>
              </>
            )}
          </div>
        )}

        {done && (
          <div className="border border-emerald-900 bg-emerald-950/30 rounded-md p-3 text-xs text-emerald-200 space-y-1" role="status">
            <p>
              Done. {done.total} stored records were changed{done.shop ? ` in shop ${done.shop}` : ''}. The customer now appears
              as <span className="font-mono">{done.reference}</span>.
            </p>
            <p className="text-emerald-300/80">
              The access history records this erase under that reference, not the email. Copies outside this app (the
              shop's own store, emails already sent, older database backups) are not changed.
            </p>
          </div>
        )}
      </div>
    </section>
  );
}
