// Plan limits (monthly return limit, reads never count, counter reset keeps the month) and the customer data erase.
// Run with:  npm run test:limits
import { eraseInRecord, recordMatches } from '../src/server/customerErase.ts';
import { provisionMerchantTenant, consumeTenantQuota, resetTenantCounters, getMerchantTenantById } from '../src/server/tenantManager.ts';

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, info = '') => {
  if (cond) pass += 1;
  else fail += 1;
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : `  ${info}`}`);
};

const made = provisionMerchantTenant({ name: 'Limit Test Shop', domain: 'limit-test-shop.example.com', platform: 'shopify', region: 'Northeast', planTier: 'starter' });
ok('limits: test shop created', made.ok, made.ok ? '' : made.error);
if (made.ok) {
  const id = made.tenant.merchantId;
  const limit = made.tenant.quota.maxMonthlyReturns;
  ok('limits: the plan has a monthly limit', limit > 0, String(limit));
  const reads = Array.from({ length: 5 }, () => consumeTenantQuota(id, 1, 0));
  ok('limits: reads are allowed and never count as returns', reads.every((r) => r.allowed) && getMerchantTenantById(id)?.metrics.returnsThisMonth === 0, String(getMerchantTenantById(id)?.metrics.returnsThisMonth));
  ok('limits: returns up to the monthly limit are allowed', consumeTenantQuota(id, 1, limit - 1).allowed);
  const over = consumeTenantQuota(id, 1, 2);
  ok('limits: going over the monthly limit is refused', !over.allowed && over.monthlyLimitReached === true && over.retryAfterSeconds > 0, JSON.stringify(over));
  ok('limits: the last allowed return still fits', consumeTenantQuota(id, 1, 1).allowed);
  ok('limits: reads still work when the month is used up', consumeTenantQuota(id, 1, 0).allowed);
  resetTenantCounters(id);
  ok('limits: resetting counters does not clear the month', getMerchantTenantById(id)?.metrics.returnsThisMonth === limit && consumeTenantQuota(id, 1, 1).monthlyLimitReached === true, String(getMerchantTenantById(id)?.metrics.returnsThisMonth));
}

// Erasing one customer's personal data
{
  const target = { email: 'jane.doe@example.com', shop: 'shop-a' };
  const rec = {
    merchant_id: 'shop-a',
    request: {
      request_id: 'R-1', merchant_id: 'shop-a', device_id: 'dev-123', reason: 'wardrobing',
      customer: { customer_id: 'C-77', email: 'Jane.Doe@example.com', name: 'Jane Doe', phone: '555-0100', lifetime_orders: 9, lifetime_returns: 4 },
      items: [{ sku: 'A', name: 'Party dress', unit_price: 180, quantity: 1 }],
    },
    decision: { risk_score: 71, action: 'DENY', reasons: ['Customer jane.doe@example.com returned 4 of 9 orders'] },
  };
  const other = { merchant_id: 'shop-b', request: { customer: { email: 'jane.doe@example.com' } } };
  ok('erase: a record of the customer in that shop matches', recordMatches(rec, target));
  ok('erase: the same email in another shop is left alone', !recordMatches(other, target));
  ok('erase: an unrelated record does not match', !recordMatches({ merchant_id: 'shop-a', note: 'nothing here' }, target));
  eraseInRecord(rec, target);
  const text = JSON.stringify(rec).toLowerCase();
  ok('erase: the email is gone everywhere, also inside text', !text.includes('jane.doe@example.com') && rec.decision.reasons[0].includes('@erased.invalid'));
  ok('erase: name, phone, customer ID and device are replaced', rec.request.customer.name === '[erased]' && rec.request.customer.phone === '[erased]' && rec.request.customer.customer_id.startsWith('erased-') && rec.request.device_id === '[erased]');
  ok('erase: numbers, reasons, decision and product names stay', rec.decision.risk_score === 71 && rec.decision.action === 'DENY' && rec.request.customer.lifetime_orders === 9 && rec.request.items[0].name === 'Party dress' && rec.request.reason === 'wardrobing');
  const rec2 = { merchant_id: 'shop-a', request: { customer: { email: 'jane.doe@example.com', customer_id: 'C-77' } } };
  eraseInRecord(rec2, target);
  ok('erase: the same customer gets the same stand-in, so their returns still group', rec2.request.customer.customer_id === rec.request.customer.customer_id);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
