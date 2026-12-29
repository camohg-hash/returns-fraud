// Plan limits: the monthly return limit is enforced, reads never count, and a counter reset never clears it.
// Run with:  npm run test:limits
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

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
