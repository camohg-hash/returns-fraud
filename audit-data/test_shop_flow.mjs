// Shop (merchant) flow test. Run it after you create a shop in the app and copy its key.
//
//   SHOP_KEY=rfa_live_xxxx node audit-data/test_shop_flow.mjs
//
// Optional, for the later steps of the flow:
//   OLD_KEY=rfa_live_old   node audit-data/test_shop_flow.mjs   (after rotating: the old key must be refused)
//   SUSPENDED=1 SHOP_KEY=...  node audit-data/test_shop_flow.mjs (after clicking Suspend: the shop must be refused)
import crypto from 'node:crypto';
import { BASE } from './lib_auth.mjs';

const C = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', bold: '\x1b[1m', dim: '\x1b[2m', off: '\x1b[0m' };
const shopKey = process.env.SHOP_KEY;
const oldKey = process.env.OLD_KEY;
const suspended = process.env.SUSPENDED === '1';
if (!shopKey && !oldKey) {
  console.log('Give a shop key, for example:\n  SHOP_KEY=rfa_live_xxxx node audit-data/test_shop_flow.mjs');
  process.exit(1);
}

const mk = (o = {}) => ({
  request_id: `QA-SHOP-${crypto.randomBytes(3).toString('hex')}`, order_id: 'SHOP-ORDER-1', order_date: '2026-11-01', return_date: '2026-11-05',
  reason: 'wrong_size', opened: false, original_packaging: true,
  customer: { customer_id: 'SHOP-CUST-1', email: 'shopper@example.test', account_created: '2024-01-15', lifetime_orders: 20, lifetime_returns: 1, prior_fraud_flags: 0, returns_last_90_days: 0 },
  items: [{ sku: 'SHIRT-1', name: 'Cotton shirt', category: 'apparel', unit_price: 40, quantity: 1 }], ...o,
});
const send = async (key, body, extra = {}) => {
  const r = await fetch(`${BASE}/api/v1/returns/score`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}`, ...extra }, body: JSON.stringify(body) });
  let json = {}; try { json = await r.json(); } catch { /* not json */ }
  return { status: r.status, json, h: r.headers };
};

let pass = 0, fail = 0;
const check = (name, ok, detail) => { ok ? pass++ : fail++; console.log(`${ok ? C.green + 'PASS' : C.red + 'FAIL'}${C.off}  ${name}${detail ? `\n      ${C.dim}${detail}${C.off}` : ''}`); };

console.log(`${C.bold}Shop flow test${C.off}   ${BASE}\n`);

if (oldKey) {
  const r = await send(oldKey, mk());
  check('STEP 4  The OLD key is refused after rotation', r.status === 401, `Old key answered ${r.status} (expected 401). ${r.json.error ?? ''}`);
}

if (shopKey) {
  const bogus = await send('rfa_live_thisisnotarealkey123456', mk());
  check('A made-up shop key is refused', bogus.status === 401, `Answered ${bogus.status} (expected 401).`);

  const ok = await send(shopKey, mk());
  if (suspended) {
    check('STEP 5  A suspended shop is refused', ok.status === 403, `Answered ${ok.status} (expected 403). ${ok.json.error ?? ''}`);
  } else {
    check('STEP 2  A return sent with the shop key is scored', ok.status === 200, `Answered ${ok.status}. Decision: ${ok.json.decision?.action} (score ${ok.json.decision?.risk_score}).`);
    const shopId = ok.h.get('x-merchant-id');
    check('STEP 3  The reply names the shop and shows its quota', Boolean(shopId) && Boolean(ok.h.get('x-tenant-quota-limit')),
      `Shop ID ${shopId ?? 'MISSING'}, quota limit ${ok.h.get('x-tenant-quota-limit')}, left ${ok.h.get('x-tenant-quota-remaining')}.`);
    check('The saved decision is tagged with the shop', ok.json.merchant_id === shopId && Boolean(shopId), `merchant_id in the decision: ${ok.json.merchant_id}`);

    const spoof = await send(shopKey, mk(), { 'x-merchant-id': 'some-other-shop' });
    check('A faked X-Merchant-Id header is ignored', spoof.json.merchant_id === shopId, `Still tagged ${spoof.json.merchant_id} (expected ${shopId}).`);

    const fraud = await send(shopKey, mk({ request_id: `QA-SHOP-FRAUD-${crypto.randomBytes(2).toString('hex')}`, reason: 'empty_box', empty_box_confirmed: true,
      customer: { customer_id: 'SHOP-FRAUDSTER', email: 'bad@example.test', account_created: '2026-12-10', lifetime_orders: 1, lifetime_returns: 1, prior_fraud_flags: 3, returns_last_90_days: 6 },
      items: [{ sku: 'TV-1', name: '4K TV', category: 'electronics', unit_price: 1200, quantity: 1 }] }));
    check('A risky return from this shop is flagged', fraud.json.decision?.action && fraud.json.decision.action !== 'approve', `Decision: ${fraud.json.decision?.action} (score ${fraud.json.decision?.risk_score}).`);

    const first = await send(shopKey, mk());
    const left0 = Number(first.h.get('x-tenant-quota-remaining'));
    const again = await send(shopKey, mk());
    const left1 = Number(again.h.get('x-tenant-quota-remaining'));
    check('Each request uses up quota', left1 === left0 - 1, `Quota left went ${left0} -> ${left1}.`);
  }
}

console.log(`\n${C.bold}${pass} passed, ${fail} failed.${C.off}  ${C.dim}Test returns have IDs starting QA-SHOP; clear them with: node audit-data/check_findings.mjs --reset-queue${C.off}`);
