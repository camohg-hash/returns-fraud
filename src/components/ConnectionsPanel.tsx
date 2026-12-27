import { useCallback, useEffect, useMemo, useState } from 'react';
import { Bell, Send, Store } from 'lucide-react';
import { toast } from '../toast';
import type { MerchantTenant } from '../engine/tenants';

/** Admin Panel > API, RMS & Batch > Connections: where security alerts and changed decisions are sent. */
interface Connections {
  alertWebhookUrl: string;
  returnsCallbackUrl: string;
  shopCallbackUrls: Record<string, string>;
  updatedAt: string | null;
  updatedBy: string | null;
  env_fallback: { alert_webhook: boolean; returns_callback: boolean };
  signed_with_webhook_secret: boolean;
}

const inputCls =
  'w-full h-9 px-2.5 text-xs font-mono bg-black text-neutral-100 border border-neutral-800 rounded-md focus:border-neutral-400 focus:outline-none';
const btnCls =
  'inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 disabled:opacity-50 cursor-pointer whitespace-nowrap';

export function ConnectionsPanel({ authToken, tenants }: { authToken: string | null; tenants: MerchantTenant[] }) {
  const [data, setData] = useState<Connections | null>(null);
  const [alertUrl, setAlertUrl] = useState('');
  const [defaultUrl, setDefaultUrl] = useState('');
  const [shopUrls, setShopUrls] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [testing, setTesting] = useState<string | null>(null);

  const headers = useMemo(
    () => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    }),
    [authToken]
  );

  const apply = (c: Connections) => {
    setData(c);
    setAlertUrl(c.alertWebhookUrl);
    setDefaultUrl(c.returnsCallbackUrl);
    setShopUrls(c.shopCallbackUrls);
  };

  const load = useCallback(async () => {
    if (!authToken) return;
    const res = await fetch('/api/admin/connections', { headers });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; connections?: Connections; error?: string };
    if (!res.ok || !j.connections) {
      toast.error(j.error ?? 'Could not load connections.');
      return;
    }
    apply(j.connections);
  }, [authToken, headers]);

  useEffect(() => {
    void load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch('/api/admin/connections', {
        method: 'PUT',
        headers,
        body: JSON.stringify({ alertWebhookUrl: alertUrl, returnsCallbackUrl: defaultUrl, shopCallbackUrls: shopUrls }),
      });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; connections?: Connections; error?: string };
      if (!res.ok || !j.connections) {
        toast.error(j.error ?? 'Could not save.');
        return;
      }
      apply(j.connections);
      toast.success('Connections saved');
    } finally {
      setBusy(false);
    }
  };

  const test = async (target: 'alert' | 'returns_platform', merchantId?: string) => {
    const key = `${target}:${merchantId ?? ''}`;
    setTesting(key);
    try {
      const res = await fetch('/api/admin/connections/test', { method: 'POST', headers, body: JSON.stringify({ target, merchantId }) });
      const j = (await res.json().catch(() => ({}))) as { ok?: boolean; message?: string; error?: string };
      if (j.ok) toast.success(j.message ?? 'Delivered');
      else toast.error(j.error ?? j.message ?? 'Test failed');
    } finally {
      setTesting(null);
    }
  };

  const dirty =
    !!data &&
    (alertUrl !== data.alertWebhookUrl ||
      defaultUrl !== data.returnsCallbackUrl ||
      JSON.stringify(shopUrls) !== JSON.stringify(data.shopCallbackUrls));

  return (
    <div className="space-y-4">
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Bell size={14} className="text-neutral-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">Security alerts</h2>
        </div>
        <p className="text-xs text-neutral-400">
          Repeated failed sign-ins, blocked requests and other security alerts are posted here as{' '}
          <span className="font-mono">{'{"text": "..."}'}</span>. Works with a Slack or Microsoft Teams incoming webhook. They
          also stay in the notification bell.
        </p>
        <label htmlFor="conn-alert" className="block text-xs font-medium text-neutral-300">
          Alert webhook URL (https)
        </label>
        <div className="flex gap-2">
          <input id="conn-alert" className={inputCls} placeholder="https://hooks.slack.com/services/..." value={alertUrl} onChange={(e) => setAlertUrl(e.target.value)} />
          <button type="button" className={btnCls} disabled={!data || dirty || testing !== null || !(data.alertWebhookUrl || data.env_fallback.alert_webhook)} onClick={() => void test('alert')}>
            <Send size={12} aria-hidden="true" />
            {testing === 'alert:' ? 'Sending...' : 'Send test'}
          </button>
        </div>
        {data && !data.alertWebhookUrl && data.env_fallback.alert_webhook && (
          <p className="text-[11px] text-neutral-500">Empty here: the server setting ALERT_WEBHOOK_URL is used.</p>
        )}
      </section>

      <section className="bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Store size={14} className="text-neutral-400" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-white">Returns platform (changed decisions)</h2>
        </div>
        <p className="text-xs text-neutral-400">
          When someone changes a decision in the Queue, the shop&apos;s returns platform (Shopify, Loop, Narvar or your own
          system) is sent <span className="font-mono">return.decision_overridden</span> with the return ID, the new decision
          and who made it.{' '}
          {data?.signed_with_webhook_secret
            ? 'Each message is signed with the webhook secret (X-Webhook-Signature) so the platform can check it came from Tudu.'
            : 'Set RMS_WEBHOOK_SECRET on the server to sign these messages.'}
        </p>
        <label htmlFor="conn-default" className="block text-xs font-medium text-neutral-300">
          Default URL for every shop (https)
        </label>
        <div className="flex gap-2">
          <input id="conn-default" className={inputCls} placeholder="https://your-returns-platform.example.com/tudu/decisions" value={defaultUrl} onChange={(e) => setDefaultUrl(e.target.value)} />
          <button type="button" className={btnCls} disabled={!data || dirty || testing !== null || !(data.returnsCallbackUrl || data.env_fallback.returns_callback)} onClick={() => void test('returns_platform')}>
            <Send size={12} aria-hidden="true" />
            {testing === 'returns_platform:' ? 'Sending...' : 'Send test'}
          </button>
        </div>
        {tenants.length > 0 && (
          <div className="pt-2 space-y-2">
            <p className="text-xs font-medium text-neutral-300">Per shop (leave empty to use the default)</p>
            {tenants.map((t) => (
              <div key={t.merchantId} className="flex items-center gap-2">
                <span className="w-44 shrink-0 truncate text-xs text-neutral-300" title={t.merchantId}>
                  {t.name} <span className="text-neutral-500">({t.platform})</span>
                </span>
                <input
                  aria-label={`Returns platform URL for ${t.name}`}
                  className={inputCls}
                  placeholder={defaultUrl || 'Uses the default URL'}
                  value={shopUrls[t.merchantId] ?? ''}
                  onChange={(e) => {
                    const v = e.target.value;
                    setShopUrls((prev) => {
                      const next = { ...prev };
                      if (v.trim()) next[t.merchantId] = v;
                      else delete next[t.merchantId];
                      return next;
                    });
                  }}
                />
                <button type="button" className={btnCls} disabled={!data || dirty || testing !== null} onClick={() => void test('returns_platform', t.merchantId)}>
                  <Send size={12} aria-hidden="true" />
                  {testing === `returns_platform:${t.merchantId}` ? 'Sending...' : 'Test'}
                </button>
              </div>
            ))}
          </div>
        )}
      </section>

      <div className="flex items-center gap-3">
        <button type="button" onClick={() => void save()} disabled={busy || !dirty} className="h-9 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer">
          {busy ? 'Saving...' : 'Save connections'}
        </button>
        {dirty && <span className="text-[11px] text-amber-300/90">Unsaved changes. Save before sending a test.</span>}
        {data?.updatedAt && !dirty && (
          <span className="text-[11px] text-neutral-500">
            Last changed {new Date(data.updatedAt).toLocaleString()} by {data.updatedBy}
          </span>
        )}
      </div>
    </div>
  );
}
