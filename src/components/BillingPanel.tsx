import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from '../toast';
import type { MerchantTenant } from '../engine/tenants';

/**
 * Manual billing (SHOP-06): the administrator records each payment by hand after the money arrives.
 * Nothing here takes money online. Payments are voided with a reason, never deleted.
 */
type Plan = 'starter' | 'growth' | 'enterprise';
interface Payment {
  paymentId: string;
  invoiceNumber: string;
  merchantId: string;
  amount: number;
  currency: string;
  method: string;
  reference: string;
  planTier: Plan;
  periodStart: string;
  periodEnd: string;
  receivedOn: string;
  note: string;
  matchesPlanPrice: boolean;
  status: 'recorded' | 'voided';
  recordedBy: string;
  recordedAt: string;
  voidedBy?: string;
  voidedAt?: string;
  voidReason?: string;
}
interface PlanChange {
  changeId: string;
  merchantId: string;
  from: Plan;
  to: Plan;
  changedBy: string;
  changedAt: string;
  reason: string;
  paymentId?: string;
}
interface ShopStatus {
  merchantId: string;
  name: string;
  planTier: Plan;
  returnsThisMonth: number;
  monthlyReturnsLimit: number;
  standing: 'never_paid' | 'paid' | 'due_soon' | 'overdue';
  paidUntil: string | null;
  daysLeft: number | null;
  blocked?: boolean;
  blockedSince?: string | null;
  lastPaymentOn: string | null;
  totalPaid: Record<string, number>;
}

const METHOD_LABELS: Record<string, string> = {
  bank_transfer: 'Bank transfer',
  cheque: 'Cheque',
  cash: 'Cash',
  card_offline: 'Card (taken outside this app)',
  paypal: 'PayPal',
  other: 'Other',
};
const STANDING: Record<ShopStatus['standing'], { label: string; cls: string }> = {
  paid: { label: 'Paid', cls: 'text-emerald-400' },
  due_soon: { label: 'Due soon', cls: 'text-amber-400' },
  overdue: { label: 'Overdue', cls: 'text-red-400' },
  never_paid: { label: 'No payment yet', cls: 'text-neutral-400' },
};

const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, days: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const validDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

export function BillingPanel({ authToken, tenants }: { authToken: string | null; tenants: MerchantTenant[] }) {
  const [shops, setShops] = useState<ShopStatus[]>([]);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [changes, setChanges] = useState<PlanChange[]>([]);
  const [prices, setPrices] = useState<Record<Plan, number>>({ starter: 0, growth: 0, enterprise: 0 });
  const [priceDraft, setPriceDraft] = useState<Record<Plan, string>>({ starter: '', growth: '', enterprise: '' });
  const [methods, setMethods] = useState<string[]>(Object.keys(METHOD_LABELS));
  const [currencies, setCurrencies] = useState<string[]>(['USD']);
  const [filterShop, setFilterShop] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const [form, setForm] = useState({
    merchantId: '',
    planTier: 'growth' as Plan,
    amount: '',
    currency: 'USD',
    method: 'bank_transfer',
    reference: '',
    periodStart: today(),
    periodEnd: addDays(today(), 30),
    receivedOn: today(),
    note: '',
    applyPlan: true,
  });

  const headers = useMemo(
    () => ({
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
      ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
    }),
    [authToken]
  );

  const load = useCallback(async () => {
    if (!authToken) return;
    try {
      const [sRes, pRes] = await Promise.all([
        fetch('/api/billing/summary', { headers }),
        fetch(`/api/billing/payments${filterShop ? `?merchantId=${encodeURIComponent(filterShop)}` : ''}`, { headers }),
      ]);
      const s = (await sRes.json().catch(() => ({}))) as { ok?: boolean; shops?: ShopStatus[]; prices?: Record<Plan, number>; methods?: string[]; currencies?: string[]; error?: string };
      const p = (await pRes.json().catch(() => ({}))) as { ok?: boolean; payments?: Payment[]; planChanges?: PlanChange[]; error?: string };
      if (!sRes.ok || !s.ok) {
        toast.error(s.error ?? 'Could not load billing.');
        return;
      }
      setShops(s.shops ?? []);
      if (s.prices) {
        setPrices(s.prices);
        setPriceDraft({ starter: String(s.prices.starter), growth: String(s.prices.growth), enterprise: String(s.prices.enterprise) });
      }
      if (s.methods) setMethods(s.methods);
      if (s.currencies) setCurrencies(s.currencies);
      if (pRes.ok && p.ok) {
        setPayments(p.payments ?? []);
        setChanges(p.planChanges ?? []);
      }
    } catch {
      toast.error('Could not reach the server to load billing.');
    }
  }, [authToken, headers, filterShop]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!form.merchantId && tenants[0]) setForm((f) => ({ ...f, merchantId: tenants[0].merchantId, planTier: tenants[0].planTier }));
  }, [tenants, form.merchantId]);

  const nameOf = (id: string) => tenants.find((t) => t.merchantId === id)?.name ?? id;

  const validate = (): Record<string, string> => {
    const e: Record<string, string> = {};
    if (!form.merchantId) e.merchantId = 'Choose a shop.';
    const amount = Number(form.amount);
    if (!form.amount.trim() || !Number.isFinite(amount) || amount <= 0) e.amount = 'Enter the amount received (more than 0).';
    else if (Math.round(amount * 100) / 100 !== amount) e.amount = 'Use at most 2 decimal places.';
    if (form.reference.trim().length < 3) e.reference = 'Enter the bank reference, cheque or receipt number (at least 3 characters).';
    if (!validDate(form.periodStart)) e.periodStart = 'Enter a real start date.';
    if (!validDate(form.periodEnd)) e.periodEnd = 'Enter a real end date.';
    else if (validDate(form.periodStart) && form.periodEnd <= form.periodStart) e.periodEnd = 'The end date must be after the start date.';
    if (!validDate(form.receivedOn)) e.receivedOn = 'Enter the real date the money arrived.';
    else if (form.receivedOn > today()) e.receivedOn = 'The date received cannot be in the future.';
    return e;
  };

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const e = validate();
    setErrors(e);
    if (Object.keys(e).length > 0) return;
    const expected = prices[form.planTier];
    if (
      form.currency === 'USD' &&
      Number(form.amount) !== expected &&
      !window.confirm(`The ${form.planTier} price is ${expected} USD but you entered ${form.amount}. Record it as entered?`)
    ) {
      return;
    }
    setBusy(true);
    try {
      const res = await fetch('/api/billing/payments', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...form, amount: Number(form.amount) }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; payment?: Payment; planApplied?: boolean };
      if (!res.ok || !data.ok || !data.payment) {
        toast.error(data.error ?? 'Could not record the payment.');
        return;
      }
      toast.success(`Recorded ${data.payment.invoiceNumber}${data.planApplied ? ' and updated the shop plan' : ''}.`);
      setForm((f) => ({ ...f, amount: '', reference: '', note: '' }));
      await load();
    } catch {
      toast.error('Could not reach the server. The payment was not saved.');
    } finally {
      setBusy(false);
    }
  };

  const voidIt = async (p: Payment) => {
    const reason = window.prompt(`Why is ${p.invoiceNumber} being voided? (5 to 300 characters)`);
    if (!reason) return;
    const res = await fetch(`/api/billing/payments/${encodeURIComponent(p.paymentId)}/void`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ reason }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) toast.error(data.error ?? 'Could not void the payment.');
    else {
      toast.success(`${p.invoiceNumber} voided.`);
      await load();
    }
  };

  const savePrices = async () => {
    const body: Record<string, number> = {};
    for (const k of ['starter', 'growth', 'enterprise'] as const) {
      const n = Number(priceDraft[k]);
      if (!Number.isFinite(n) || n < 0) {
        toast.error(`The ${k} price must be a number of 0 or more.`);
        return;
      }
      body[k] = n;
    }
    const res = await fetch('/api/billing/prices', { method: 'PUT', headers, body: JSON.stringify(body) });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) toast.error(data.error ?? 'Could not save the prices.');
    else {
      toast.success('Plan prices saved.');
      await load();
    }
  };

  const field = 'w-full px-3 py-2 bg-black border border-neutral-800 rounded-md text-white text-xs placeholder:text-neutral-600 focus:outline-none focus:border-neutral-500';
  const err = (k: string) => (errors[k] ? <span role="alert" className="block text-[11px] text-red-400 mt-0.5">{errors[k]}</span> : null);

  return (
    <section className="mt-8 space-y-5" aria-label="Billing and payments">
      <div>
        <h3 className="text-sm font-semibold text-white">Billing and payments</h3>
        <p className="text-xs text-neutral-400">
          Payments are recorded by hand after the money arrives. Nothing is charged here. A wrong entry is voided with a reason; it is never deleted.
        </p>
      </div>

      <div className="overflow-x-auto border border-neutral-800 rounded-md">
        <table className="w-full text-xs">
          <thead className="bg-neutral-950 text-neutral-400">
            <tr>
              <th className="text-left px-3 py-2">Shop</th>
              <th className="text-left px-3 py-2">Plan</th>
              <th className="text-left px-3 py-2">Payment status</th>
              <th className="text-left px-3 py-2">Paid until</th>
              <th className="text-left px-3 py-2">Total paid</th>
              <th className="text-left px-3 py-2">Returns this month</th>
            </tr>
          </thead>
          <tbody>
            {shops.map((s) => (
              <tr key={s.merchantId} className="border-t border-neutral-800">
                <td className="px-3 py-2 text-white">{s.name}</td>
                <td className="px-3 py-2 text-neutral-300 capitalize">{s.planTier}</td>
                <td className={`px-3 py-2 font-medium ${STANDING[s.standing].cls}`}>
                  {s.blocked ? 'Blocked' : STANDING[s.standing].label}
                  {s.daysLeft !== null && s.standing !== 'never_paid' ? ` (${s.daysLeft < 0 ? `${-s.daysLeft} days late` : `${s.daysLeft} days left`})` : ''}
                </td>
                <td className="px-3 py-2 font-mono text-neutral-300">{s.paidUntil ?? '-'}</td>
                <td className="px-3 py-2 font-mono text-neutral-300">
                  {Object.entries(s.totalPaid).map(([c, v]) => `${v.toLocaleString()} ${c}`).join(', ') || '-'}
                </td>
                <td className="px-3 py-2 font-mono text-neutral-300">{s.returnsThisMonth.toLocaleString()} / {s.monthlyReturnsLimit.toLocaleString()}</td>
              </tr>
            ))}
            {shops.length === 0 && (
              <tr><td colSpan={6} className="px-3 py-6 text-center text-neutral-500">No shops yet.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      <form onSubmit={(e) => void submit(e)} className="p-5 rounded-md bg-neutral-950 border border-neutral-800 space-y-4" noValidate>
        <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">Record a payment</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          <label className="space-y-1">
            <span className="text-neutral-400">Shop</span>
            <select className={field} value={form.merchantId} onChange={(e) => setForm({ ...form, merchantId: e.target.value, planTier: tenants.find((t) => t.merchantId === e.target.value)?.planTier ?? form.planTier })}>
              {tenants.map((t) => <option key={t.merchantId} value={t.merchantId}>{t.name}</option>)}
            </select>
            {err('merchantId')}
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Plan paid for</span>
            <select className={field} value={form.planTier} onChange={(e) => setForm({ ...form, planTier: e.target.value as Plan })}>
              <option value="starter">Starter ({prices.starter} USD)</option>
              <option value="growth">Growth ({prices.growth} USD)</option>
              <option value="enterprise">Enterprise ({prices.enterprise} USD)</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Amount received</span>
            <input className={field} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder={String(prices[form.planTier])} />
            {err('amount')}
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Currency</span>
            <select className={field} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })}>
              {currencies.map((c) => <option key={c}>{c}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">How it was paid</span>
            <select className={field} value={form.method} onChange={(e) => setForm({ ...form, method: e.target.value })}>
              {methods.map((m) => <option key={m} value={m}>{METHOD_LABELS[m] ?? m}</option>)}
            </select>
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Reference (bank ref, cheque or receipt no.)</span>
            <input className={field} value={form.reference} onChange={(e) => setForm({ ...form, reference: e.target.value })} />
            {err('reference')}
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Date money arrived</span>
            <input type="date" className={field} value={form.receivedOn} max={today()} onChange={(e) => setForm({ ...form, receivedOn: e.target.value })} />
            {err('receivedOn')}
          </label>
          <span />
          <label className="space-y-1">
            <span className="text-neutral-400">Covers from</span>
            <input type="date" className={field} value={form.periodStart} onChange={(e) => setForm({ ...form, periodStart: e.target.value })} />
            {err('periodStart')}
          </label>
          <label className="space-y-1">
            <span className="text-neutral-400">Covers until</span>
            <input type="date" className={field} value={form.periodEnd} onChange={(e) => setForm({ ...form, periodEnd: e.target.value })} />
            {err('periodEnd')}
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="text-neutral-400">Note (optional)</span>
            <input className={field} maxLength={500} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
        </div>
        <label className="inline-flex items-center gap-2 text-xs text-neutral-300">
          <input type="checkbox" className="accent-white" checked={form.applyPlan} onChange={(e) => setForm({ ...form, applyPlan: e.target.checked })} />
          <span>Also switch the shop to this plan (recorded in the plan history)</span>
        </label>
        <div>
          <button type="submit" disabled={busy} className="px-4 py-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-40 cursor-pointer">
            {busy ? 'Saving…' : 'Record payment'}
          </button>
        </div>
      </form>

      <div className="p-5 rounded-md bg-neutral-950 border border-neutral-800 space-y-3">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">Plan prices (USD per period)</h4>
        <div className="flex flex-wrap items-end gap-3 text-xs">
          {(['starter', 'growth', 'enterprise'] as const).map((k) => (
            <label key={k} className="space-y-1">
              <span className="text-neutral-400 capitalize">{k}</span>
              <input className={`${field} w-28`} inputMode="decimal" value={priceDraft[k]} onChange={(e) => setPriceDraft({ ...priceDraft, [k]: e.target.value })} />
            </label>
          ))}
          <button type="button" onClick={() => void savePrices()} className="px-3 py-2 text-xs font-semibold text-neutral-200 bg-neutral-900 border border-neutral-700 rounded-md hover:bg-neutral-800 cursor-pointer">Save prices</button>
        </div>
        <p className="text-[11px] text-neutral-500">Used only to warn when an amount does not match the plan. Set your real prices here.</p>
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">Payment records</h4>
          <select aria-label="Filter by shop" className={`${field} w-56`} value={filterShop} onChange={(e) => setFilterShop(e.target.value)}>
            <option value="">All shops</option>
            {tenants.map((t) => <option key={t.merchantId} value={t.merchantId}>{t.name}</option>)}
          </select>
        </div>
        <div className="overflow-x-auto border border-neutral-800 rounded-md">
          <table className="w-full text-xs">
            <thead className="bg-neutral-950 text-neutral-400">
              <tr>
                <th className="text-left px-3 py-2">Invoice</th>
                <th className="text-left px-3 py-2">Shop</th>
                <th className="text-left px-3 py-2">Amount</th>
                <th className="text-left px-3 py-2">Method / reference</th>
                <th className="text-left px-3 py-2">Covers</th>
                <th className="text-left px-3 py-2">Recorded by</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.paymentId} className={`border-t border-neutral-800 ${p.status === 'voided' ? 'opacity-50' : ''}`}>
                  <td className="px-3 py-2 font-mono text-white">{p.invoiceNumber}{p.status === 'voided' && <span className="ml-2 text-red-400">VOID</span>}</td>
                  <td className="px-3 py-2 text-neutral-300">{nameOf(p.merchantId)}</td>
                  <td className="px-3 py-2 font-mono text-neutral-200">
                    {p.amount.toLocaleString()} {p.currency}
                    {!p.matchesPlanPrice && <span title="Not the plan price" className="ml-1 text-amber-400">≠ price</span>}
                  </td>
                  <td className="px-3 py-2 text-neutral-300">{METHOD_LABELS[p.method] ?? p.method} · <span className="font-mono">{p.reference}</span></td>
                  <td className="px-3 py-2 font-mono text-neutral-300">{p.periodStart} → {p.periodEnd}</td>
                  <td className="px-3 py-2 text-neutral-400">{p.recordedBy}<div className="text-[10px]">{new Date(p.recordedAt).toLocaleString()}</div>{p.voidReason && <div className="text-[10px] text-red-400">Void: {p.voidReason} ({p.voidedBy})</div>}</td>
                  <td className="px-3 py-2 text-right">
                    {p.status === 'recorded' && (
                      <button type="button" onClick={() => void voidIt(p)} className="text-[11px] text-neutral-400 hover:text-red-400 underline cursor-pointer">Void</button>
                    )}
                  </td>
                </tr>
              ))}
              {payments.length === 0 && (
                <tr><td colSpan={7} className="px-3 py-6 text-center text-neutral-500">No payments recorded yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="text-xs font-semibold uppercase tracking-wider text-neutral-300">Plan change history</h4>
        <ul className="border border-neutral-800 rounded-md divide-y divide-neutral-800 text-xs">
          {changes.map((c) => (
            <li key={c.changeId} className="px-3 py-2 text-neutral-300">
              <span className="text-white">{nameOf(c.merchantId)}</span>: {c.from} → {c.to} · {c.reason} · by {c.changedBy} · {new Date(c.changedAt).toLocaleString()}
            </li>
          ))}
          {changes.length === 0 && <li className="px-3 py-4 text-center text-neutral-500">No plan changes yet.</li>}
        </ul>
      </div>
    </section>
  );
}
