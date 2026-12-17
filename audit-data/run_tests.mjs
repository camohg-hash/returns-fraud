// Runs audit-data/test_cases.mjs against the local API and prints PASS/FAIL per case.
// Usage (server running):  node audit-data/run_tests.mjs [area]      e.g.  node audit-data/run_tests.mjs validation
// A FAIL is a candidate bug: expectations come from the code's own rule descriptions.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cases } from './test_cases.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const BASE = process.env.BASE_URL || 'http://localhost:3000';
const env = Object.fromEntries(
  fs.readFileSync(path.join(here, '..', '.env'), 'utf8').split('\n')
    .filter((l) => l.includes('=') && !l.trim().startsWith('#'))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
const KEY = process.env.FRAUD_AGENT_API_KEY || env.FRAUD_AGENT_API_KEY;
const only = process.argv[2];

const results = [];
for (const c of cases) {
  if (only && c.area !== only) continue;
  const s = c.send;
  const headers = { ...(s.headers || {}) };
  if (s.raw !== undefined || s.body !== undefined) headers['content-type'] = 'application/json';
  if (s.auth !== false) headers.authorization = `Bearer ${s.authKey || KEY}`;
  let status = 0, body = null, err = '';
  try {
    const res = await fetch(BASE + s.path, {
      method: s.method || 'POST',
      headers,
      body: s.raw !== undefined ? s.raw : s.body !== undefined ? JSON.stringify(s.body) : undefined,
    });
    status = res.status;
    const text = await res.text();
    try { body = JSON.parse(text); } catch { body = text; }
  } catch (e) { err = String(e.message || e); }

  const fails = [];
  if (err) fails.push('request failed: ' + err);
  const e = c.expect;
  if (!err && !e.status.includes(status)) fails.push(`status ${status}, wanted ${e.status.join('/')}`);
  const d = body && body.decision;
  if (!err && status === 200 && d) {
    const names = (d.signals || []).map((x) => x.name);
    if (e.action && d.action !== e.action) fails.push(`action "${d.action}", wanted "${e.action}" (score ${d.risk_score})`);
    if (e.signal && !names.includes(e.signal)) fails.push(`signal "${e.signal}" did not fire (fired: ${names.join(', ') || 'none'}; score ${d.risk_score})`);
    if (e.notSignal && names.includes(e.notSignal)) fails.push(`signal "${e.notSignal}" fired but should not`);
    if (e.minScore !== undefined && d.risk_score < e.minScore) fails.push(`score ${d.risk_score} below ${e.minScore}`);
    if (e.maxScore !== undefined && d.risk_score > e.maxScore) fails.push(`score ${d.risk_score} above ${e.maxScore}`);
  }
  if (!err && e.check) {
    const msg = e.check({ status, body });
    if (msg) fails.push(msg);
  }
  results.push({ id: c.id, area: c.area, name: c.name, status, ok: fails.length === 0, why: fails.join('; ') });
}

let pass = 0;
for (const r of results) {
  if (r.ok) pass++;
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.id.padEnd(5)} [${r.area}] ${r.name}${r.ok ? '' : '\n        -> ' + r.why}`);
}
console.log(`\n${pass}/${results.length} passed, ${results.length - pass} failed`);
// Some cases may change server state (e.g. the policy). Always restore the default policy.
try {
  await fetch(BASE + '/api/v1/policy/reset', { method: 'POST', headers: { authorization: `Bearer ${KEY}` } });
  console.log('Policy reset to defaults after the run.');
} catch { /* server may be down */ }
fs.writeFileSync(path.join(here, 'test_results.json'), JSON.stringify(results, null, 2));
