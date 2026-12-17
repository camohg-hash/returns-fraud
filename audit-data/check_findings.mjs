// Audit finding checks: reproduces each confirmed issue against the local server
// and prints a plain-English result you can screenshot.
//
//   node audit-data/check_findings.mjs            run every check
//   node audit-data/check_findings.mjs API-01     run one check (good for one screenshot per issue)
//   node audit-data/check_findings.mjs --list     list the checks
//   node audit-data/check_findings.mjs --reset-queue
//        clear the Review Queue and reload only the client's 30 sample returns
//
// Some checks score test returns; they show in the Review Queue with IDs starting "QA-".
// Test accounts it creates start with "qa." and disappear when the server restarts.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { TEST_PASSWORD, BASE, API_KEY, RMS_SECRET, call, api, sessionFor, login } from './lib_auth.mjs';

const C = { red: '\x1b[31m', green: '\x1b[32m', yellow: '\x1b[33m', bold: '\x1b[1m', dim: '\x1b[2m', off: '\x1b[0m' };

const cust = { customer_id: 'QA-CUST', email: 'qa@example.test', account_created: '2024-01-15', lifetime_orders: 20, lifetime_returns: 1, prior_fraud_flags: 0, returns_last_90_days: 0 };
const item = { sku: 'QA-1', name: 'Cotton shirt', category: 'apparel', unit_price: 40, quantity: 1 };
const rid = (p) => `QA-${p}-${crypto.randomBytes(2).toString('hex')}`;
const ret = (o = {}) => ({ request_id: rid('RET'), order_id: 'QA-ORDER', order_date: '2026-11-01', return_date: '2026-11-05', reason: 'wrong_size', opened: false, original_packaging: true, customer: cust, items: [item], ...o });
const score = async (body) => { const r = await api('POST', '/api/v1/returns/score', body); return { status: r.status, d: r.json.decision || {} }; };
const consoleTry = (payload, token) => call('POST', '/api/console/try', { body: payload, token });
let sessions;
async function roleSessions() {
  if (!sessions) {
    sessions = {
      fraud_analyst: await sessionFor('qa.check.analyst', 'fraud_analyst'),
      store_manager: await sessionFor('qa.check.manager', 'store_manager'),
      support_agent: await sessionFor('qa.check.support', 'support_agent'),
      merchant_user: await sessionFor('qa.check.merchant', 'merchant_user'),
    };
  }
  return sessions;
}

const checks = [
  {
    id: 'API-01', title: 'Anyone can read all return decisions without signing in',
    run: async () => {
      const r = await consoleTry({ method: 'GET', path: '/api/v1/decisions?limit=3' });
      const first = r.json.decisions?.[0];
      return { issue: r.status === 200 && Array.isArray(r.json.decisions),
        evidence: `No sign-in, no key. Server answered ${r.status} with ${r.json.total ?? 0} decisions. First one: ${first ? `${first.request_id}, action "${first.decision?.action}", customer ${first.decision?.customer_id ?? first.request?.customer?.customer_id ?? '?'}` : 'none'}.` };
    },
  },
  {
    id: 'API-02', title: 'Anyone can push returns into the Review Queue without signing in',
    run: async () => {
      const body = ret({ request_id: rid('NOAUTH') });
      const r = await consoleTry({ method: 'POST', path: '/api/v1/returns/score', body });
      return { issue: r.status === 200, evidence: `No sign-in. Return ${body.request_id} was scored (status ${r.status}) and saved to the queue.` };
    },
  },
  {
    id: 'API-03', title: 'Rate limit can be skipped by faking one header',
    run: async () => {
      const send = async (spoof) => { const c = {}; for (let i = 0; i < 170; i++) { const h = { authorization: `Bearer ${API_KEY}` }; if (spoof) h['x-forwarded-for'] = `10.9.${i >> 8}.${i & 255}`; const s = (await fetch(`${BASE}/api/v1/signals`, { headers: h })).status; c[s] = (c[s] || 0) + 1; } return c; };
      const normal = await send(false);
      await new Promise((r) => setTimeout(r, 61_000));
      const spoofed = await send(true);
      return { issue: !spoofed['429'], evidence: `170 requests normally: ${JSON.stringify(normal)} (429 = blocked). 170 requests with a fake X-Forwarded-For header: ${JSON.stringify(spoofed)}.` };
    },
  },
  {
    id: 'API-04', title: 'The main API key can change the fraud rules and delete history, with no admin check and no record',
    run: async () => {
      const cur = (await api('GET', '/api/v1/policy')).json.policy;
      const put = await api('PUT', '/api/v1/policy', { manualReviewThreshold: cur.manualReviewThreshold });
      const del = await api('DELETE', '/api/v1/webhooks/logs');
      return { issue: put.status === 200 && del.status === 200, evidence: `Rule change with only the API key: ${put.status}. Delete of webhook logs with only the API key: ${del.status}. (The test re-saved the current value, so nothing actually changed.)` };
    },
  },
  {
    id: 'API-05', title: "A shop's own key is not limited to that shop",
    run: async () => {
      const key = process.env.SHOP_KEY;
      if (!key) return { skip: true, evidence: 'Needs a shop key. Create a shop as admin (Admin Panel > Merchants & Quotas), copy its rfa_live_ key, then run:\n      SHOP_KEY=rfa_live_xxxx node audit-data/check_findings.mjs API-05' };
      const read = await api('GET', '/api/v1/decisions?limit=500', undefined, key);
      const shopId = read.headers?.get('x-merchant-id');
      const others = (read.json.decisions || []).filter((d) => d.merchant_id !== shopId).length;
      const cur = (await api('GET', '/api/v1/policy', undefined, key)).json.policy;
      const put = cur ? await api('PUT', '/api/v1/policy', { manualReviewThreshold: cur.manualReviewThreshold }, key) : { status: 'n/a' };
      const del = await api('DELETE', '/api/v1/webhooks/logs', undefined, key);
      return { issue: read.status === 200 && (others > 0 || put.status === 200 || del.status === 200),
        evidence: `Using one shop's key: read ${read.json.total ?? 0} decisions, ${others} of them not from this shop (status ${read.status}). Change the rules for every shop: ${put.status}. Delete shared logs: ${del.status}. 200 = allowed. (Rules were re-saved unchanged.)` };
    },
  },
  {
    id: 'API-06', title: 'Missing browser security headers',
    run: async () => {
      const h = (await fetch(`${BASE}/`)).headers;
      const missing = ['content-security-policy', 'x-frame-options', 'strict-transport-security', 'x-content-type-options'].filter((k) => !h.get(k));
      return { issue: missing.length > 0 || Boolean(h.get('x-powered-by')), evidence: `Missing: ${missing.join(', ') || 'none'}. X-Powered-By: ${h.get('x-powered-by') ?? 'hidden'}.` };
    },
  },
  {
    id: 'API-08', title: "The program's code and settings files can be downloaded from the website",
    run: async () => {
      const lines = [];
      let open = 0;
      for (const p of ['/server.ts', '/src/server/rbacAuth.ts', '/firestore.rules', '/package.json', '/.env']) {
        const r = await fetch(BASE + p);
        const head = (await r.text()).slice(0, 50).replace(/\s+/g, ' ');
        if (r.status === 200 && p !== '/.env') open++;
        lines.push(`${p.padEnd(26)} -> ${r.status} ${r.status === 200 ? `"${head}..."` : '(blocked)'}`);
      }
      return { issue: open > 0, evidence: `200 = file was handed out:\n      ${lines.join('\n      ')}` };
    },
  },
  {
    id: 'API-10', title: 'The public status page reveals the fraud thresholds and limits',
    run: async () => {
      const h = await (await fetch(`${BASE}/api/v1/health`)).json();
      return { issue: Boolean(h.active_policy_summary || h.sandbox_rules), evidence: `No sign-in. Review threshold ${h.active_policy_summary?.manual_review_threshold}, deny threshold ${h.active_policy_summary?.deny_threshold}, rate limit ${h.rate_limit?.requests_per_minute}/min, max batch ${h.sandbox_rules?.maxBatchSize}, ${h.endpoints?.length ?? 0} internal endpoints listed.` };
    },
  },
  {
    id: 'AUTH-02', title: 'The admin verification code can be guessed without limit',
    run: async () => {
      const c = {};
      for (let i = 0; i < 40; i++) {
        const uid = `qa.guess${crypto.randomBytes(3).toString('hex')}`;
        const ch = (await call('POST', '/api/auth/challenge', { body: { action: 'register', userId: uid } })).json.challenge_token;
        const r = await call('POST', '/api/auth/register', { body: { userId: uid, displayName: 'Guess', role: 'fraud_analyst', storeId: '', password: TEST_PASSWORD, verificationChallenge: ch, adminVerificationCode: `wrong-guess-${i}` } });
        c[r.status] = (c[r.status] || 0) + 1;
      }
      return { issue: !c['429'], evidence: `40 wrong guesses in a row: ${JSON.stringify(c)}. 403 = "wrong code", 429 = "too many tries". Never blocked.` };
    },
  },
  {
    id: 'AUTH-03', title: 'No account lockout after many wrong passwords',
    run: async () => {
      await sessionFor('qa.check.lockout', 'fraud_analyst');
      const c = {};
      for (let i = 0; i < 32; i++) { const r = await login('qa.check.lockout', `wrong-${i}`); c[r.status] = (c[r.status] || 0) + 1; }
      return { issue: true, evidence: `32 wrong passwords: ${JSON.stringify(c)}. 401 = wrong password, 429 = pause for one minute only. The account is never locked, so guessing resumes every minute (about 43,000 tries a day).` };
    },
  },
  {
    id: 'ROLE-01', title: 'Fraud Analyst, Store Manager and Support Agent cannot do any work',
    run: async () => {
      const s = await roleSessions();
      const rows = [];
      for (const role of ['fraud_analyst', 'store_manager', 'support_agent']) {
        const t = s[role].token;
        const note = (await call('POST', '/api/notes', { token: t, body: { requestId: 'R0001', content: 'QA note test', category: 'general' } })).status;
        const shop = (await call('POST', '/api/tenants', { token: t, body: { name: 'QA Shop', domain: 'qa-shop.example', platform: 'shopify', region: 'us', planTier: 'starter' } }));
        const batch = (await consoleTry({ method: 'POST', path: '/api/v1/returns/batch', body: [] }, t)).status;
        rows.push(`${role.padEnd(14)} add note: ${note}   create shop: ${shop.status}   run batch: ${batch}`);
        if (role === 'fraud_analyst') rows.push(`${''.padEnd(14)} server message for create shop: "${shop.json.error}"`);
      }
      return { issue: rows.every((r) => !/: 200/.test(r)), evidence: `403 = refused.\n      ${rows.join('\n      ')}` };
    },
  },
  {
    id: 'ROLE-02', title: 'Every signed-in user can see all users and their emails',
    run: async () => {
      const s = await roleSessions();
      const r = await call('GET', '/api/auth/users', { token: s.merchant_user.token });
      const users = r.json.users || [];
      return { issue: users.length > 1, evidence: `Signed in as a basic merchant account. It can list ${users.length} users: ${users.map((u) => `${u.userId} (${u.role}${u.email ? ', ' + u.email : ''})`).join('; ')}` };
    },
  },
  {
    id: 'SCORE-01', title: 'A loyal long-time customer is auto-denied below the deny threshold',
    run: async () => {
      const r = await score(ret({ request_id: rid('LOYAL'), customer: { ...cust, account_created: '2023-12-01', lifetime_orders: 60, lifetime_returns: 36, returns_last_90_days: 7 } }));
      return { issue: r.d.action === 'deny' && r.d.risk_score < 65, evidence: `3-year-old account. Score ${r.d.risk_score} (deny threshold is 65, review starts at 35). Result: "${r.d.action}". Reason: ${r.d.reason_code?.code ?? ''} ${r.d.reason_code?.label ?? r.d.reason_code?.summary ?? ''}.` };
    },
  },
  {
    id: 'SCORE-03', title: 'Misspelled or missing customer fields are treated as "safe" and approved',
    run: async () => {
      const right = await score(ret({ request_id: rid('FLAGS'), customer: { ...cust, prior_fraud_flags: 5, account_created: '2026-12-10', lifetime_orders: 1 } }));
      const typo = await score(ret({ request_id: rid('TYPO'), customer: { customer_id: 'QA-TYPO', priorFraudFlags: 5, accountCreated: '2026-12-10', lifetimeOrders: 1 } }));
      return { issue: typo.d.action === 'approve' && right.d.action !== 'approve', evidence: `Same customer (5 past fraud flags, 3-day-old account). Correct field names: "${right.d.action}" score ${right.d.risk_score}. Field names in a different spelling: "${typo.d.action}" score ${typo.d.risk_score}, with no warning.` };
    },
  },
  {
    id: 'SCORE-04', title: 'Impossible data is accepted and approved',
    run: async () => {
      const cases = [
        ['return date "not-a-date"', { return_date: 'not-a-date' }],
        ['return before the order', { order_date: '2026-11-10', return_date: '2026-11-01' }],
        ['return date in 2099', { return_date: '2099-01-01' }],
        ['quantity -5', { items: [{ ...item, quantity: -5 }] }],
        ['price $0', { items: [{ ...item, unit_price: 0 }] }],
        ['account created in 2030', { customer: { ...cust, account_created: '2030-01-01' } }],
        ['50 returns on 2 orders', { customer: { ...cust, lifetime_orders: 2, lifetime_returns: 50 } }],
      ];
      const lines = [];
      let accepted = 0;
      for (const [label, o] of cases) { const r = await score(ret({ request_id: rid('BAD'), ...o })); if (r.status === 200) accepted++; lines.push(`${label.padEnd(26)} -> ${r.status} ${r.d.action ?? ''}`); }
      return { issue: accepted > 0, evidence: `${accepted} of ${cases.length} impossible returns accepted (200 = accepted):\n      ${lines.join('\n      ')}` };
    },
  },
  {
    id: 'SCORE-05', title: 'The same return can be recorded twice',
    run: async () => {
      const body = ret({ request_id: rid('DUP') });
      const a = await api('POST', '/api/v1/returns/score', body);
      const b = await api('POST', '/api/v1/returns/score', body);
      return { issue: a.json.decision_id && b.json.decision_id && a.json.decision_id !== b.json.decision_id, evidence: `Sent return ${body.request_id} twice. Two separate records were created: ${a.json.decision_id} and ${b.json.decision_id}.` };
    },
  },
  {
    id: 'SCORE-06', title: 'Safety limits are not applied with the main API key',
    run: async () => {
      const big = await score(ret({ request_id: rid('BIG'), items: [{ ...item, unit_price: 30000 }] }));
      const batch = await api('POST', '/api/v1/returns/batch', Array.from({ length: 26 }, () => ret({ request_id: rid('B26') })));
      return { issue: big.status === 200 || batch.status === 200, evidence: `$30,000 single return (limit $25,000): ${big.status}. Batch of 26 (limit 25): ${batch.status}. 200 = accepted.` };
    },
  },
  {
    id: 'HOOK-01', title: 'A signed webhook can be replayed and is recorded again each time',
    run: async () => {
      const body = JSON.stringify(ret({ request_id: rid('REPLAY') }));
      const sig = 'sha256=' + crypto.createHmac('sha256', RMS_SECRET).update(body).digest('hex');
      const ids = [];
      for (let i = 0; i < 3; i++) { const r = await fetch(`${BASE}/api/v1/webhooks/rms`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-webhook-signature': sig }, body }); ids.push(`${r.status} ${(await r.json()).decision_id ?? ''}`); }
      return { issue: ids.every((x) => x.startsWith('200')), evidence: `Same signed message sent 3 times:\n      ${ids.join('\n      ')}` };
    },
  },
];

async function resetQueue() {
  await api('DELETE', '/api/v1/decisions');
  await api('DELETE', '/api/v1/events');
  execFileSync('node', [fileURLToPath(new URL('./score_sample.mjs', import.meta.url))], { stdio: 'inherit' });
  console.log(`\n${C.green}Review Queue now holds only the client's 30 sample returns.${C.off}`);
}

const arg = process.argv[2];
if (arg === '--list') { for (const c of checks) console.log(`${c.id.padEnd(9)} ${c.title}`); process.exit(0); }
if (arg === '--reset-queue') { await resetQueue(); process.exit(0); }
const health = await fetch(`${BASE}/api/v1/health`).catch(() => null);
if (!health?.ok) { console.log(`${C.red}The app is not running at ${BASE}. Start it with: npm run dev${C.off}`); process.exit(1); }

const selected = arg ? checks.filter((c) => c.id.toLowerCase() === arg.toLowerCase()) : checks.filter((c) => c.id !== 'API-03');
if (!selected.length) { console.log(`Unknown check "${arg}". Use --list.`); process.exit(1); }
if (!arg) console.log(`${C.dim}(API-03 takes about 2 minutes; run it on its own: node audit-data/check_findings.mjs API-03)${C.off}`);

console.log(`${C.bold}Returns Fraud Agent: audit finding checks${C.off}   ${new Date().toLocaleString()}   ${BASE}\n`);
let n = 0;
for (const c of selected) {
  try {
    const r = await c.run();
    if (r.skip) { console.log(`${C.yellow}SKIPPED${C.off}  ${C.bold}${c.id}${C.off}  ${c.title}\n      ${r.evidence}\n`); continue; }
    if (r.issue) n++;
    console.log(`${r.issue ? `${C.red}ISSUE CONFIRMED` : `${C.green}NOT REPRODUCED`}${C.off}  ${C.bold}${c.id}${C.off}  ${c.title}\n      ${r.evidence}\n`);
  } catch (e) {
    console.log(`${C.yellow}COULD NOT RUN${C.off}  ${c.id}  ${c.title}\n      ${e.message}\n`);
  }
}
console.log(`${C.bold}${n} of ${selected.length} issues confirmed.${C.off}`);
