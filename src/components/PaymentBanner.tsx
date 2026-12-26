import { useEffect, useState } from 'react';
import { AlertTriangle, Ban } from 'lucide-react';

interface MyShopBilling {
  name: string;
  standing: 'never_paid' | 'paid' | 'due_soon' | 'overdue';
  paidUntil: string | null;
  daysLeft: number | null;
  blocked: boolean;
  blockedSince: string | null;
  blockFrom: string | null;
  message: string | null;
  adminEmail: string | null;
}

/**
 * Tells the people of a shop when its payment is due soon (7 days ahead) and why it is blocked
 * once the payment is overdue. Shows nothing when everything is paid.
 */
export function PaymentBanner({ token }: { token: string }) {
  const [shop, setShop] = useState<MyShopBilling | null>(null);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/billing/my-shop', {
          headers: { Authorization: `Bearer ${token}`, 'X-Requested-With': 'ReturnsFraudConsole' },
        });
        if (!res.ok) return;
        const data = (await res.json()) as { shop?: MyShopBilling | null };
        if (!cancelled) setShop(data.shop ?? null);
      } catch {
        // Ignore: the banner simply stays as it was.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), 15 * 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [token]);

  if (!shop) return null;
  const contact = shop.adminEmail ? (
    <a href={`mailto:${shop.adminEmail}`} className="underline underline-offset-2 hover:text-white">
      {shop.adminEmail}
    </a>
  ) : (
    'the administrator'
  );

  if (shop.blocked) {
    return (
      <div role="alert" className="mb-4 flex gap-3 rounded-lg border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm text-red-200">
        <Ban size={18} className="mt-0.5 shrink-0 text-red-400" aria-hidden="true" />
        <div>
          <div className="font-semibold text-red-100">{shop.name} is blocked: payment overdue</div>
          <p className="mt-0.5 text-red-200/90">
            The paid period ended on {shop.paidUntil}. Since {shop.blockedSince}, returns cannot be scored and API
            calls from this shop are refused. Contact {contact} to renew: access comes back as soon as the payment is
            recorded.
          </p>
        </div>
      </div>
    );
  }

  if (shop.standing === 'due_soon' && shop.daysLeft !== null) {
    const when = shop.daysLeft === 0 ? 'today' : `in ${shop.daysLeft} day${shop.daysLeft === 1 ? '' : 's'}`;
    return (
      <div role="status" className="mb-4 flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-sm text-amber-100">
        <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-400" aria-hidden="true" />
        <div>
          <div className="font-semibold">Payment due {when}</div>
          <p className="mt-0.5 text-amber-100/90">
            {shop.name} is paid until {shop.paidUntil}. If no payment is recorded, the shop will be blocked from{' '}
            {shop.blockFrom} and returns cannot be scored. Contact {contact} to renew.
          </p>
        </div>
      </div>
    );
  }
  return null;
}
