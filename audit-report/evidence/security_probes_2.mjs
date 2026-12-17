// Re-runnable security probes. Usage: node audit-report/evidence/security_probes_2.mjs   (server on :3000)
import fs from 'node:fs';
import { base } from '../../audit-data/test_cases.mjs';
const B = process.env.BASE_URL || 'http://localhost:3000';
const env = Object.fromEntries(fs.readFileSync(new URL('../../.env', import.meta.url), 'utf8').split('\n').filter(l=>l.includes('=')&&!l.startsWith('#')).map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1)]));
const KEY = env.FRAUD_AGENT_API_KEY;
const H = { 'content-type':'application/json', 'x-requested-with':'ReturnsFraudConsole' };
const out = [];
const log = (s) => { out.push(s); console.log(s); };

// S1: login brute force, same IP
let codes = [];
for (let i=0;i<40;i++){ const r = await fetch(B+'/api/auth/login',{method:'POST',headers:H,body:JSON.stringify({userId:'nobody-a',password:'wrong-'+i})}); codes.push(r.status); }
log('S1 40 wrong logins for one userId (status codes): '+codes.join(' '));
// S2: rate limit is keyed per userId -> rotate userId, same IP
codes = [];
for (let i=0;i<40;i++){ const r = await fetch(B+'/api/auth/login',{method:'POST',headers:H,body:JSON.stringify({userId:'nobody-'+i,password:'wrong'})}); codes.push(r.status); }
log('S2 40 wrong logins rotating userId (status codes): '+codes.join(' '));
// S3: sandbox limit bypass with the API key
let r = await fetch(B+'/api/v1/returns/batch',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+KEY},body:JSON.stringify({requests:Array.from({length:26},(_,i)=>base({request_id:'AUD-B'+i}))})});
log('S3 batch of 26 with API key only: HTTP '+r.status+' (sandbox says max 25)');
// S4: > $25,000 single return
const big = base({request_id:'AUD-BIG'}); big.items=[{sku:'X',name:'Gem',category:'jewelry',unit_price:90000,quantity:1}];
r = await fetch(B+'/api/v1/returns/score',{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+KEY},body:JSON.stringify(big)});
log('S4 single $90,000 return with API key only: HTTP '+r.status+' (sandbox says max $25,000)');
// S5: policy change using only the API key (no admin, no MFA)
const pol = await (await fetch(B+'/api/v1/policy',{headers:{authorization:'Bearer '+KEY}})).json();
r = await fetch(B+'/api/v1/policy',{method:'PUT',headers:{'content-type':'application/json',authorization:'Bearer '+KEY},body:JSON.stringify(pol.policy||pol)});
log('S5 PUT /policy with API key only: HTTP '+r.status+' (should be 401/403)');
await fetch(B+'/api/v1/policy/reset',{method:'POST',headers:{authorization:'Bearer '+KEY}});
// S6: destructive delete with API key only
r = await fetch(B+'/api/v1/decisions',{method:'DELETE',headers:{authorization:'Bearer '+KEY}});
log('S6 DELETE /decisions with API key only: HTTP '+r.status+' (wipes the whole decision ledger)');
// S7: impersonate any merchant tenant with global key
r = await fetch(B+'/api/v1/decisions',{headers:{authorization:'Bearer '+KEY,'x-merchant-id':'does-not-exist'}});
log('S7 X-Merchant-Id header with global key: HTTP '+r.status+' (global key can pick any tenant)');
// S8: unauthenticated info disclosure
const h = await (await fetch(B+'/api/v1/health')).json();
log('S8 /health without key discloses: sandbox_rules, rate_limit, ledger_count='+h.ledger_count+', endpoints='+h.endpoints.length);
// S9: source code served over HTTP
for (const p of ['/server.ts','/src/server/rbacAuth.ts','/firestore.rules','/security_spec.md']) { const x = await fetch(B+p); log('S9 GET '+p+' -> HTTP '+x.status+' ('+(await x.text()).length+' bytes)'); }
// S10: response headers
r = await fetch(B+'/');
log('S10 headers: x-powered-by='+r.headers.get('x-powered-by')+', CSP='+r.headers.get('content-security-policy')+', X-Frame-Options='+r.headers.get('x-frame-options')+', HSTS='+r.headers.get('strict-transport-security')+', nosniff='+r.headers.get('x-content-type-options'));
fs.writeFileSync(new URL('./security_probes_2.txt', import.meta.url), out.join('\n')+'\n');
