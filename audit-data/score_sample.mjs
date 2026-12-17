// Runs the client's labelled sample returns through the local scoring API
// (POST /api/v1/returns/score) and compares the decisions to the is_fraud labels.
// Usage (server must be running):  node audit-data/score_sample.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:3000';

// --- read FRAUD_AGENT_API_KEY from ../.env (not printed) ---
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(here, '..', '.env'), 'utf8')
    .split('\n')
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
);
const apiKey = process.env.FRAUD_AGENT_API_KEY || env.FRAUD_AGENT_API_KEY;

// --- tiny CSV parser (no quoted commas in this file) ---
const [head, ...lines] = fs
  .readFileSync(path.join(here, 'client_sample_returns.csv'), 'utf8')
  .trim()
  .split('\n');
const cols = head.split(',');
const rows = lines.map((l) => Object.fromEntries(l.split(',').map((v, i) => [cols[i], v])));

const REASON = {
  'Wrong size': 'wrong_size',
  'Did not fit': 'wrong_size',
  'Defective': 'defective',
  'Changed mind': 'changed_mind',
  'Not as described': 'not_as_described',
  'Damaged in shipping': 'damaged',
  'Box was empty': 'empty_box',
  'Worn once': 'changed_mind',
  'Allergic reaction': 'not_as_described',
  'Duplicate gift': 'changed_mind',
};

const addDays = (iso, d) => new Date(Date.parse(iso) + d * 864e5).toISOString().slice(0, 10);

// Map one CSV row to the canonical ReturnRequest. The fraud_type and is_fraud
// columns are never sent to the API (no label leakage).
function toRequest(r) {
  const cond = r.item_condition;
  const returns90 = Number(r.customer_returns_90d);
  const rate = Number(r.customer_return_rate_90d);
  const orders90 = rate > 0 ? Math.round(returns90 / rate) : returns90;
  const price = Number(r.item_price);
  const refund = Number(r.return_amount);
  return {
    request_id: r.return_id,
    customer: {
      customer_id: r.customer_id,
      email: `${r.customer_id.toLowerCase()}@example.test`,
      account_created: addDays(r.return_date, -Number(r.account_age_days)),
      lifetime_orders: Math.max(orders90, returns90),
      lifetime_returns: returns90,
      prior_fraud_flags: 0,
      returns_last_90_days: returns90,
    },
    items: [
      {
        sku: `${r.product_category.toUpperCase()}-${r.return_id}`,
        name: r.product_category,
        category: r.product_category.toLowerCase(),
        unit_price: price,
        quantity: 1,
      },
    ],
    order_date: r.purchase_date,
    return_date: r.return_date,
    reason: REASON[r.return_reason] || 'changed_mind',
    opened: ['opened', 'used', 'worn', 'damaged'].includes(cond),
    original_packaging: cond !== 'missing_item',
    wear_detected: cond === 'worn',
    empty_box_confirmed: cond === 'missing_item',
    serial_mismatch: cond === 'different_item',
    no_receipt_return: r.has_receipt === '0',
    receipt_tampered: refund > price, // refund requested exceeds the price on the sale
    refund_method: r.refund_method,
    purchase_store_id: r.store_id,
    return_store_id: r.store_id,
  };
}

const out = [];
for (const r of rows) {
  const res = await fetch(`${BASE}/api/v1/returns/score`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(toRequest(r)),
  });
  const body = await res.json().catch(() => ({}));
  const d = body.decision || body;
  out.push({
    id: r.return_id,
    label: Number(r.is_fraud),
    type: r.fraud_type || '',
    status: res.status,
    action: d.action || `ERR ${body.error?.message || body.error || res.status}`,
    score: d.risk_score ?? '',
    reasons: (d.flag_reasons || []).slice(0, 2).join(' | '),
  });
}

fs.writeFileSync(path.join(here, 'results.json'), JSON.stringify(out, null, 2));

console.log('id     label type               action          score reasons');
for (const o of out)
  console.log(
    `${o.id}  ${o.label}     ${o.type.padEnd(18)} ${String(o.action).padEnd(15)} ${String(o.score).padEnd(5)} ${o.reasons}`
  );

const ok = out.filter((o) => o.status === 200);
const flagged = (o) => o.action !== 'approve';
const tp = ok.filter((o) => o.label === 1 && flagged(o)).length;
const fn = ok.filter((o) => o.label === 1 && !flagged(o)).length;
const fp = ok.filter((o) => o.label === 0 && flagged(o)).length;
const tn = ok.filter((o) => o.label === 0 && !flagged(o)).length;
const pct = (a, b) => (b ? ((100 * a) / b).toFixed(1) + '%' : 'n/a');
console.log(`\nScored ${ok.length}/${out.length}  (flagged = manual_review or deny)`);
console.log(`TP ${tp}  FN ${fn}  FP ${fp}  TN ${tn}`);
console.log(`precision ${pct(tp, tp + fp)}  recall ${pct(tp, tp + fn)}  false-positive rate ${pct(fp, fp + tn)}`);
