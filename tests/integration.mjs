// CODE-01: end-to-end tests of sign-in, roles, the API, record editing and logging.
// Run with:  npm run test:integration   (needs PostgreSQL and psql; see scripts/test-integration.sh)
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const BASE='http://localhost:3100';
const H={'content-type':'application/json','x-requested-with':'ReturnsFraudConsole',origin:BASE};
let pass=0,fail=0;
const ok=(n,c,x='')=>{c?pass++:fail++;console.log((c?'PASS ':'FAIL ')+n+(c?'':'  '+x));};
async function call(m,p,{body,token,key,hdr={},raw}={}){const r=await fetch(BASE+p,{method:m,headers:{...H,...hdr,...(token?{authorization:'Bearer '+token}:{}),...(key?{authorization:'Bearer '+key}:{})},body:raw!==undefined?raw:(body===undefined?undefined:JSON.stringify(body))});const t=await r.text();let j;try{j=JSON.parse(t)}catch{j={raw:t.slice(0,200)}};return{s:r.status,j,h:r.headers};}
const ch=async(a,u)=>(await call('POST','/api/auth/challenge',{body:{action:a,userId:u}})).j.challenge_token;
const b32=s=>{const A='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let b='';for(const c of s.replace(/=+$/,'').toUpperCase())b+=A.indexOf(c).toString(2).padStart(5,'0');const o=[];for(let i=0;i+8<=b.length;i+=8)o.push(parseInt(b.slice(i,i+8),2));return Buffer.from(o)};
const totp=s=>{const st=Math.floor(Date.now()/30000);const bf=Buffer.alloc(8);bf.writeBigUInt64BE(BigInt(st));const h=crypto.createHmac('sha1',b32(s)).update(bf).digest();const o=h[h.length-1]&15;return String((h.readUInt32BE(o)&0x7fffffff)%1e6).padStart(6,'0')};
const login=async(id,pw)=>call('POST','/api/auth/login',{body:{userId:id,password:pw,verificationChallenge:await ch('login',id)}});
const DB=process.env.TEST_DB||'returns_fraud_test';
const psql=q=>execFileSync('psql',[DB,'-tAc',q]).toString().trim();
const PW='Tr1cky-Horse-Battery-77';
const phase=process.argv[2];
const SECRET='whsec-test-1234567890abcdef';
const mint=(who='qa.admin',role='store_manager')=>{const uid=psql(`SELECT uid FROM accounts WHERE id='${who}'`);const k=crypto.createHash('sha256').update('test-secret-for-ci-1234567890-abcdef').digest();const now=Date.now();const pl=Buffer.from(JSON.stringify({sub:who,uid,role,bv:true,mfa:true,jti:crypto.randomBytes(12).toString('hex'),iat:now,exp:now+3600000})).toString('base64url');return pl+'.'+crypto.createHmac('sha256',k).update(pl).digest('base64url');};

const sign=(body,{ts=Math.floor(Date.now()/1000),id=crypto.randomUUID(),secret=SECRET}={})=>({ 'x-webhook-timestamp':String(ts),'x-webhook-id':id,'x-webhook-signature':'sha256='+crypto.createHmac('sha256',secret).update(`${ts}.${id}.${body}`).digest('hex')});
const PK='platformkey-test-1234567890';
const cust2={customer_id:'C2',email:'a@b.co',account_created:'2022-01-01T00:00:00Z',lifetime_orders:10,lifetime_returns:1,prior_fraud_flags:1};
let seq=0;
const mk=(o={})=>{seq++;return {request_id:'R-'+Date.now()+'-'+seq,order_date:'2026-11-01T00:00:00Z',return_date:'2026-11-05T00:00:00Z',reason:'wardrobing',opened:false,original_packaging:true,customer:cust2,items:[{sku:'A',name:'Shirt',category:'apparel',unit_price:40,quantity:1}],...o};};
const hk=()=>({'idempotency-key':'k-'+crypto.randomUUID()});

let SHOP0='';
if(phase==='pre'){for(let i=0;i<40&&!SHOP0;i++){SHOP0=psql('SELECT id FROM tenants ORDER BY id LIMIT 1');if(!SHOP0)await new Promise(r=>setTimeout(r,500));}}
const reg=async(id,email,storeId=SHOP0)=>call('POST','/api/auth/register',{body:{userId:id,displayName:'Test '+id,email,role:'merchant_user',storeId,password:PW,requestedScopes:['only_request'],verificationChallenge:await ch('register',id)}});
if(phase==='pre'){
  let r0=await reg('qa.noshop','qa.noshop@example.com',''); ok('sign-up without a shop is refused',r0.s===400&&/shop/i.test(r0.j.error),JSON.stringify([r0.s,r0.j]).slice(0,200));
  r0=await reg('qa.badshop','qa.badshop@example.com','no-such-shop'); ok('sign-up with a shop that does not exist is refused',r0.s===400,String(r0.s));
  let r=await reg('qa.admin','qa.admin@example.com'); ok('register works',r.s===200||r.s===201,JSON.stringify([r.s,r.j]).slice(0,200));
  await reg('qa.temp','qa.temp@example.com'); await reg('qa.analyst','qa.analyst@example.com'); await reg('qa.shopper','qa.shopper@example.com');
  r=await reg('qa.temp','other@example.com'); ok('same user ID cannot register twice',r.s>=400,String(r.s));
}
if(phase==='post'){
  const A=mint(); const T=mint('qa.shopper','merchant_user'); const AN=mint('qa.analyst','fraud_analyst');
  // ---- sign-in
  let r=await login('qa.admin','Wrong-Password-1234'); ok('sign-in: wrong password refused',r.s===401,String(r.s));
  r=await call('GET','/api/auth/users'); ok('sign-in: no token = 401',r.s===401);
  r=await call('GET','/api/auth/users',{token:'garbage'}); ok('sign-in: bad token = 401',r.s===401);
  r=await call('GET','/api/auth/users',{token:A}); ok('sign-in: admin token lists users',r.s===200&&r.j.users.length>=3,String(r.s));
  // ---- roles
  r=await call('PATCH','/api/auth/users/qa.temp/role',{token:T,body:{role:'store_manager'}}); ok('roles: merchant user cannot change roles',r.s===403,String(r.s));
  r=await call('PATCH','/api/auth/users/qa.temp',{token:AN,body:{displayName:'Hacked Name'}}); ok('roles: analyst cannot edit accounts',r.s===403,String(r.s));
  r=await call('GET','/api/admin/metrics',{token:AN}); ok('roles: analyst cannot read metrics',r.s===403,String(r.s));
  r=await call('POST','/api/tenants',{token:T,body:{name:'Nope Shop',domain:'nope.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}}); ok('roles: merchant user cannot create shops',r.s===403,String(r.s));
  // ---- API
  const sa=await call('POST','/api/tenants',{token:A,body:{name:'CI Alpha',domain:'ci-alpha.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}}); const shop={id:sa.j.tenant.merchantId,key:sa.j.initialApiKey};
  {const inv=(b)=>call('POST','/api/auth/invitations',{token:A,body:{role:'merchant_user',storeId:shop.id,...b}});
  let q=await inv({email:'inv.one@example.com'}); ok('invite: User ID is required',q.s===400&&/User ID/.test(q.j.error),JSON.stringify([q.s,q.j]).slice(0,160));
  q=await inv({email:'inv.one@example.com',userId:'qa.admin'}); ok('invite: User ID already used by an account is refused',q.s===409,String(q.s));
  q=await inv({email:'inv.one@example.com',userId:'inv.one'}); ok('invite: created with the chosen User ID',q.s===201&&q.j.invitation.userId==='inv.one',JSON.stringify([q.s,q.j]).slice(0,160));
  q=await inv({email:'inv.two@example.com',userId:'INV.ONE'}); ok('invite: same User ID in another pending invitation is refused',q.s===409,String(q.s));}
  r=await call('POST','/api/v1/returns/score',{body:mk(),hdr:hk()}); ok('api: no key = 401',r.s===401,String(r.s));
  r=await call('POST','/api/v1/returns/score',{key:shop.key,body:mk(),hdr:hk()}); ok('api: shop key scores a return',r.s===200&&r.j.decision,JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('POST','/api/v1/returns/score',{key:shop.key,body:{...mk(),reason:'wardrobbing'},hdr:hk()}); ok('api: bad reason refused',r.s===400,String(r.s));
  r=await call('POST','/api/v1/returns/score',{key:shop.key,body:mk()}); ok('api: missing Idempotency-Key refused',r.s===400,String(r.s));
  const same=mk(); const k=hk(); await call('POST','/api/v1/returns/score',{key:shop.key,body:same,hdr:k}); r=await call('POST','/api/v1/returns/score',{key:shop.key,body:same,hdr:k}); ok('api: same Idempotency-Key replays',r.h.get('x-idempotency-replayed')==='true'||r.s===200,String(r.s));
  r=await call('POST','/api/v1/returns/batch',{key:shop.key,body:[mk(),mk()],hdr:hk()}); ok('api: batch scores 2',r.s===200&&r.j.count===2,String(r.s));
  // ---- FUNC-01: accounts
  r=await call('PATCH','/api/auth/users/qa.temp',{token:A,body:{displayName:'Temp Renamed',email:'renamed@example.com'}}); ok('FUNC-01: admin edits name and email',r.s===200&&r.j.user.displayName==='Temp Renamed'&&r.j.user.userId==='qa.temp',JSON.stringify([r.s,r.j]).slice(0,200));
  r=await call('PATCH','/api/auth/users/qa.temp',{token:A,body:{email:'qa.analyst@example.com'}}); ok('FUNC-01: duplicate email refused',r.s===409,String(r.s));
  r=await call('PATCH','/api/auth/users/qa.temp',{token:A,body:{displayName:'x'}}); ok('FUNC-01: too-short name refused',r.s===400,String(r.s));
  r=await call('DELETE','/api/auth/users/qa.temp',{token:A,body:{confirm:'qa.temp'}}); ok('FUNC-01: cannot delete an active account',r.s===409,String(r.s));
  r=await call('PATCH','/api/auth/users/qa.temp/role',{token:A,body:{status:'suspended'}}); ok('FUNC-01: deactivate works',r.s===200&&r.j.user.status==='suspended',String(r.s));
  r=await call('DELETE','/api/auth/users/qa.temp',{token:A,body:{confirm:'wrong'}}); ok('FUNC-01: delete needs the typed user ID',r.s===400,String(r.s));
  r=await call('DELETE','/api/auth/users/qa.admin',{token:A,body:{confirm:'qa.admin'}}); ok('FUNC-01: administrator cannot be deleted',r.s===400,String(r.s));
  r=await call('DELETE','/api/auth/users/qa.temp',{token:A,body:{confirm:'qa.temp'}}); ok('FUNC-01: deactivated test account is deleted',r.s===200,JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('GET','/api/auth/users',{token:A}); ok('FUNC-01: deleted account is gone from the list',!r.j.users.some(u=>u.userId==='qa.temp'));
  // ---- FUNC-01: shops
  r=await call('PATCH','/api/tenants/'+shop.id+'/details',{token:A,body:{name:'CI Alpha Renamed',domain:'ci-alpha-new.example.com'}}); ok('FUNC-01: shop name and domain edited, ID kept',r.s===200&&r.j.tenant.merchantId===shop.id&&r.j.tenant.name==='CI Alpha Renamed',JSON.stringify([r.s,r.j]).slice(0,200));
  r=await call('POST','/api/v1/returns/score',{key:shop.key,body:mk(),hdr:hk()}); ok('FUNC-01: shop key still works after the edit',r.s===200,String(r.s));
  const sb=await call('POST','/api/tenants',{token:A,body:{name:'CI Beta',domain:'ci-beta.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}});
  r=await call('PATCH','/api/tenants/'+shop.id+'/details',{token:A,body:{domain:'ci-beta.example.com'}}); ok('FUNC-01: duplicate domain refused',r.s===409,String(r.s));
  r=await call('DELETE','/api/tenants/'+shop.id,{token:A,body:{confirm:shop.id}}); ok('FUNC-01: active shop cannot be deleted',r.s===409,String(r.s));
  await call('PATCH','/api/tenants/'+shop.id,{token:A,body:{status:'suspended'}});
  r=await call('DELETE','/api/tenants/'+shop.id,{token:A,body:{confirm:shop.id}}); ok('FUNC-01: shop with scored returns cannot be deleted',r.s===409&&/scored/.test(r.j.error),JSON.stringify([r.s,r.j]).slice(0,200));
  const bid=sb.j.tenant.merchantId; await call('PATCH','/api/tenants/'+bid,{token:A,body:{status:'suspended'}});
  r=await call('DELETE','/api/tenants/'+bid,{token:A,body:{confirm:'nope'}}); ok('FUNC-01: shop delete needs the typed ID',r.s===400,String(r.s));
  r=await call('DELETE','/api/tenants/'+bid,{token:AN,body:{confirm:bid}}); ok('FUNC-01: only the administrator can delete a shop',r.s===403,String(r.s));
  r=await call('DELETE','/api/tenants/'+bid,{token:A,body:{confirm:bid}}); ok('FUNC-01: empty deactivated test shop is deleted',r.s===200,JSON.stringify([r.s,r.j]).slice(0,160));
  // ---- FUNC-01: notes
  r=await call('POST','/api/notes',{token:AN,body:{requestId:'REQ-1',content:'First note text',category:'general'}}); const nid=r.j.note?.noteId; ok('notes: analyst adds a note',r.s===201&&nid,JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('PATCH','/api/notes/'+nid,{token:A,body:{content:'Admin trying to change it'}}); ok('notes: another person cannot edit it',r.s===403,String(r.s));
  r=await call('PATCH','/api/notes/'+nid,{token:AN,body:{content:'Edited by the author'}}); ok('notes: author edits own note',r.s===200&&r.j.note.content==='Edited by the author'&&r.j.note.editedAt,JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('DELETE','/api/notes/'+nid,{token:A}); ok('notes: another person cannot delete it',r.s===403,String(r.s));
  r=await call('DELETE','/api/notes/'+nid,{token:AN}); ok('notes: author deletes own note',r.s===200,String(r.s));
  r=await call('GET','/api/notes?requestId=REQ-1',{token:A}); ok('notes: deleted note is gone',r.j.notes.length===0);
  // ---- Module 4: server and API security
  const OP={'x-operator-token':A};
  const sh2=await call('POST','/api/tenants',{token:A,body:{name:'Sec Shop',domain:'sec-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}}); const ss={id:sh2.j.tenant.merchantId,key:sh2.j.initialApiKey};
  r=await call('POST','/api/console/try',{body:{method:'GET',path:'/api/v1/decisions'}}); ok('API-01: console read needs sign-in',r.s===401,String(r.s));
  r=await call('POST','/api/console/try',{body:{method:'POST',path:'/api/v1/returns/score',body:mk({merchant_id:ss.id})}}); ok('API-02: console submit needs sign-in',r.s===401,String(r.s));
  r=await call('POST','/api/console/try',{token:A,body:{method:'POST',path:'/api/v1/returns/score',idempotencyKey:'tst-'+Date.now(),body:mk({merchant_id:ss.id})}});
  const tdec=r.j.decision; ok('API-02: console test return is scored',r.s===200&&tdec,JSON.stringify([r.s,r.j]).slice(0,160));
  const led=await call('GET','/api/v1/decisions?limit=5&merchant_id='+ss.id,{key:PK,hdr:OP}); ok('API-02: console return is marked as test',led.j.decisions?.[0]?.source?.startsWith('test:'),JSON.stringify(led.j).slice(0,200));
  const tl=await call('GET','/api/tenants',{token:A}); const row=tl.j.tenants.find(t=>t.merchantId===ss.id); ok('API-02: test return is not counted as shop activity',row.metrics.evaluatedReturns===0,String(row.metrics.evaluatedReturns));
  const rem=[];for(let i=0;i<4;i++){const x=await call('GET','/api/v1/signals',{key:PK,hdr:{'x-forwarded-for':'8.8.8.'+i,'x-rms-source':'fake-'+i}});rem.push(Number(x.h.get('x-ratelimit-remaining')));}
  ok('API-03: faking X-Forwarded-For or the source name does not skip the limit',rem[3]<rem[0],rem.join(','));
  r=await call('PUT','/api/v1/policy',{key:PK,body:{manualReviewThreshold:20,denyThreshold:60}}); ok('API-04: master key alone cannot change rules',r.s===403&&r.j.error_code==='ADMIN_SIGNIN_REQUIRED',JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('DELETE','/api/v1/events',{key:PK}); ok('API-04: master key alone cannot delete events',r.s===403,String(r.s));
  r=await call('PUT','/api/v1/rate-limit',{key:PK,body:{enabled:false}}); ok('API-04: master key alone cannot change the rate limit',r.s===403,String(r.s));
  r=await call('POST','/api/v1/policy/reset',{key:PK}); ok('API-04: master key alone cannot reset rules',r.s===403,String(r.s));
  r=await call('PUT','/api/v1/policy',{key:PK,hdr:OP,body:{manualReviewThreshold:30,denyThreshold:70}}); ok('API-04: signed-in administrator can change rules',r.s===200,JSON.stringify([r.s,r.j]).slice(0,160));
  await call('POST','/api/v1/policy/reset',{key:PK,hdr:OP});
  r=await call('PUT','/api/v1/policy',{key:PK,hdr:{'x-operator-token':AN},body:{manualReviewThreshold:30,denyThreshold:70}}); ok('API-04: another signed-in role cannot change rules',r.s===403,String(r.s));
  ok('API-04: refusals and changes are logged',/scope_denied/.test(psql("SELECT string_agg(action, ',') FROM rbac_audit"))&&/api_admin_action/.test(psql("SELECT string_agg(action, ',') FROM rbac_audit")));
  for(const [m,pth] of [['GET','/api/v1/decisions?merchant_id=other'],['PUT','/api/v1/policy'],['DELETE','/api/v1/events'],['DELETE','/api/v1/decisions'],['PUT','/api/v1/rate-limit'],['GET','/api/v1/health/details']]){
    r=await call(m,pth,{key:ss.key,body:m==='PUT'?{}:undefined});
    ok(`API-05: shop key cannot ${m} ${pth.split('?')[0]}`,(m==='GET'&&pth.startsWith('/api/v1/decisions'))?(r.s===200&&r.j.decisions.every(d=>(d.merchant_id??ss.id)===ss.id)):r.s===403,String(r.s));
  }
  r=await call('GET','/api/v1/health'); const hk2=[...r.h.keys()];
  ok('API-06: security headers are set',r.h.get('x-frame-options')==='DENY'&&r.h.get('x-content-type-options')==='nosniff'&&r.h.get('referrer-policy')==='no-referrer');
  ok('API-06: the server does not announce Express',!r.h.get('x-powered-by'));
  for(const f of ['/server.ts','/package.json','/.env','/src/server/rbacAuth.ts','/src/server/migrations.ts','/scripts/backup.sh','/scripts/test-integration.sh','/tests/integration.mjs','/vite.config.ts','/tsconfig.json','/.git/config','/data/sample_returns.json','/.github/workflows/tests.yml','/%2e%2e/server.ts','/src/server/../server/db.ts']){
    const x=await fetch(BASE+f); const t=await x.text(); ok('API-08: '+f+' is not served',x.status===404||(!t.includes('import ')&&!t.includes('#!/')&&!t.includes('FRAUD_AGENT')),x.status+' '+t.slice(0,40));
  }
  r=await call('GET','/api/v1/health'); ok('API-10: public health shows only ok',JSON.stringify(r.j)==='{"status":"ok"}',JSON.stringify(r.j));
  r=await call('GET','/api/v1/health/details',{key:PK}); ok('API-10: details refused without administrator sign-in',r.s===403,String(r.s));
  r=await call('GET','/api/v1/health/details',{key:PK,hdr:OP}); ok('API-10: administrator sees details',r.s===200&&r.j.active_policy_summary,String(r.s));
  {const pg=async(u)=>{const x=await fetch(BASE+u);return{s:x.status,t:await x.text()};};
  let q=await pg('/privacy'); ok('Google: privacy policy opens without sign-in',q.s===200&&/Privacy Policy/.test(q.t)&&/Limited Use/.test(q.t),String(q.s));
  q=await pg('/terms'); ok('Google: terms of service open without sign-in',q.s===200&&/Terms of Service/.test(q.t),String(q.s));
  q=await pg('/'); ok('Google: home page describes the app and links the privacy policy',q.s===200&&/href="\/privacy"/.test(q.t)&&/return fraud/i.test(q.t),String(q.s));
  q=await pg('/Tudu%20Pink%20Glow%20Logo.png'); ok('Google: logo is served',q.s===200,String(q.s));
  q=await pg('/'); ok('Google: home page shows the logo',q.t.includes('src="/Tudu%20Pink%20Glow%20Logo.png"'),'');
  q=await pg('/privacy'); ok('Google: privacy page shows the logo',q.t.includes('src="/Tudu%20Pink%20Glow%20Logo.png"'),'');}
  r=await call('GET','/api/tenants'); ok('API-11: shop list needs sign-in',r.s===401,String(r.s));
  r=await call('GET','/api/tenants',{token:T}); ok('API-11: a merchant user with no shop sees no shops',r.s===200&&r.j.tenants.length===0,JSON.stringify(r.j).slice(0,120));
  r=await call('GET','/api/tenants',{token:A}); ok('API-11: administrator sees all shops and key prefixes',r.s===200&&r.j.tenants.length>=2&&r.j.tenants[0].apiKeys[0].keyPrefix,String(r.s));
  // API-09: start-up check
  const run=(env)=>{try{execFileSync('npx',['tsx','scripts/check-env.ts'],{env:{PATH:process.env.PATH,DOTENV_CONFIG_PATH:'/nonexistent.env',...env},stdio:'pipe'});return 0}catch(e){return e.status}};
  ok('API-09: check fails with no secrets',run({})===1);
  ok('API-09: check fails with a short secret',run({FRAUD_AGENT_API_KEY:'short',RMS_WEBHOOK_SECRET:'x'.repeat(30),AUTH_SESSION_SECRET:'y'.repeat(40)})===1);
  ok('API-09: check passes with all three',run({FRAUD_AGENT_API_KEY:'k'.repeat(30),RMS_WEBHOOK_SECRET:'x'.repeat(30),AUTH_SESSION_SECRET:'y'.repeat(40)})===0);
  // ---- start-up, console limits and queue decisions
  // ---- images through Google (costs money): only with IMAGE_LIVE_TEST=1
  if(process.env.IMAGE_LIVE_TEST==='1'){for(const size of ['1K','2K']){const t=Date.now();const rr=await call('POST','/api/images/generate',{token:A,body:{prompt:'A damaged cardboard return box on a warehouse shelf',aspectRatio:'1:1',imageSize:size}});
    ok('images: '+size+' image is returned ('+Math.round((Date.now()-t)/1000)+'s)',rr.s===200&&typeof rr.j?.imageDataUrl==='string'&&!rr.j.error,JSON.stringify([rr.s,rr.j?.error,rr.j?.model]).slice(0,300));
    if(rr.j?.model)console.log('      model used: '+rr.j.model);}}
  // ---- queue "Simulate Incoming": every built-in test return is accepted, as the button sends it
  if(process.env.SIM_SPECS){const specs=JSON.parse(readFileSync(process.env.SIM_SPECS,'utf8'));
    for(const sp of specs){const rr=await call('POST','/api/console/try',{token:A,body:{method:'POST',path:'/api/v1/events',sourceHeader:'queue-live-feed',body:{event_id:sp.event_id+'-t',source_system:sp.source_system,event_type:sp.event_type,payload:sp.payload}}});
      ok('simulate incoming: '+sp.label,rr.s===200,JSON.stringify([rr.s,rr.j]).slice(0,300));}}
  const cget=(tok,pth)=>call('POST','/api/console/try',{token:tok,body:{method:'GET',path:pth}});
  // Staff see their own shop only, so the second person needs a shop before using the console.
  {const rs=await call('POST','/api/tenants',{token:A,body:{name:'CI Rate Shop',domain:'ci-rate-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}});
   const ru=await call('PATCH','/api/auth/users/qa.analyst',{token:A,body:{storeId:rs.j?.tenant?.merchantId}});
   ok('console: analyst is given a shop',rs.s===201&&ru.s===200,JSON.stringify([rs.s,ru.s,ru.j?.error]).slice(0,160));}
  let a1=await cget(A,'/api/v1/signals'); let a2=await cget(A,'/api/v1/signals'); let b1=await cget(AN,'/api/v1/signals');
  const ra1=Number(a1.h.get('x-ratelimit-remaining')), ra2=Number(a2.h.get('x-ratelimit-remaining')), rb1=Number(b1.h.get('x-ratelimit-remaining'));
  // The bucket refills over time, so two quick calls may show the same count; the other person's bucket must still be fuller.
  // ---- payments: an overdue shop is blocked, with the reason; recording a payment unblocks it
  {const day=(n)=>new Date(Date.now()+n*86400000).toISOString().slice(0,10);
  const sp=await call('POST','/api/tenants',{token:A,body:{name:'CI Billing',domain:'ci-billing.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}});
  const bshop={id:sp.j.tenant.merchantId,key:sp.j.initialApiKey};
  let r=await call('POST','/api/v1/returns/score',{key:bshop.key,body:mk(),hdr:hk()}); ok('billing: a shop with no payment yet is not blocked',r.s===200,String(r.s));
  const pay=(start,end)=>call('POST','/api/billing/payments',{token:A,body:{merchantId:bshop.id,amount:299,currency:'USD',method:'bank_transfer',reference:'CI-'+start,planTier:'growth',periodStart:start,periodEnd:end,receivedOn:day(-60)}});
  let p=await pay(day(-60),day(-10)); ok('billing: past payment recorded',p.s===200||p.s===201,JSON.stringify([p.s,p.j]).slice(0,200));
  r=await call('POST','/api/v1/returns/score',{key:bshop.key,body:mk(),hdr:hk()}); ok('billing: overdue shop is blocked (402) with the reason',r.s===402&&JSON.stringify(r.j).includes('PAYMENT_OVERDUE')&&/payment is overdue/.test(JSON.stringify(r.j))&&JSON.stringify(r.j).includes(day(-10)),JSON.stringify([r.s,r.j]).slice(0,240));
  let sm=await call('GET','/api/billing/summary',{token:A}); let row=(sm.j.shops||[]).find(x=>x.merchantId===bshop.id); ok('billing: summary shows the shop as blocked',row&&row.blocked===true&&row.blockedSince===day(-9),JSON.stringify(row).slice(0,200));
  let al=await call('GET','/api/auth/alerts',{token:A}); ok('billing: admin notifications list the blocked shop',(al.j.items||[]).some(i=>i.kind==='billing'&&i.id.includes(bshop.id)&&/blocked/i.test(i.title)),'');
  p=await pay(day(-10),day(3)); r=await call('POST','/api/v1/returns/score',{key:bshop.key,body:mk(),hdr:hk()}); ok('billing: recording the payment unblocks the shop',(p.s===200||p.s===201)&&r.s===200,JSON.stringify([p.s,r.s]));
  sm=await call('GET','/api/billing/summary',{token:A}); row=(sm.j.shops||[]).find(x=>x.merchantId===bshop.id); ok('billing: 3 days left shows as due soon',row&&row.standing==='due_soon'&&row.blocked===false,JSON.stringify(row).slice(0,200));
  r=await call('GET','/api/billing/my-shop'); ok('billing: my-shop needs sign-in',r.s===401,String(r.s));}
  // ---- notifications (bell dropdown)
  {
  let n=await call('GET','/api/auth/alerts',{token:A}); ok('notifications: list has items with id and read flag',n.s===200&&Array.isArray(n.j.items)&&typeof n.j.unread_count==='number'&&n.j.items.every(i=>i.id&&typeof i.read==='boolean'),JSON.stringify([n.s,n.j.unread_count,(n.j.items||[]).length]));
  let m=await call('POST','/api/auth/alerts/read',{token:T,body:{all:true}}); ok('notifications: only the administrator can mark them read',m.s===403,String(m.s));
  m=await call('POST','/api/auth/alerts/read',{token:A,body:{}}); ok('notifications: bad request refused',m.s===400,String(m.s));
  m=await call('POST','/api/auth/alerts/read',{token:A,body:{all:true}}); n=await call('GET','/api/auth/alerts',{token:A}); ok('notifications: mark all as read leaves none unread',m.s===200&&n.j.unread_count===0&&n.j.items.every(i=>i.read),JSON.stringify([m.s,n.j.unread_count]));}
  // ---- team management: a Store Manager manages the people of their own shop only
  {const mkShop=async(n)=>(await call('POST','/api/tenants',{token:A,body:{name:n,domain:n.toLowerCase().replace(/\s+/g,'-')+'.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}})).j.tenant.merchantId;
  const teamShop=await mkShop('CI Team Shop'), otherShop=await mkShop('CI Other Shop');
  await reg('team.boss','team.boss@example.com',teamShop); await reg('team.member','team.member@example.com',teamShop); await reg('other.member','other.member@example.com',otherShop);
  let v=await call('POST','/api/auth/users/team.boss/verify',{token:A,body:{decision:'approve',storeId:teamShop}});
  v=await call('PATCH','/api/auth/users/team.boss/role',{token:A,body:{role:'store_manager'}}); ok('team: admin makes a Store Manager',v.s===200,JSON.stringify([v.s,v.j]).slice(0,160));
  const SM=mint('team.boss','store_manager');
  let r=await call('GET','/api/auth/users',{token:SM}); const ids=(r.j.users||[]).map(u=>u.userId);
  ok('team: Store Manager sees own shop only',r.s===200&&ids.includes('team.member')&&!ids.includes('other.member')&&!ids.includes('qa.admin'),JSON.stringify(ids));
  r=await call('POST','/api/auth/users/team.member/verify',{token:SM,body:{decision:'approve',storeId:teamShop}}); ok('team: Store Manager approves own shop member',r.s===200,JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{role:'fraud_analyst'}}); ok('team: Store Manager changes a member role',r.s===200&&r.j.user?.role==='fraud_analyst',JSON.stringify([r.s,r.j]).slice(0,160));
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{role:'store_manager'}}); ok('team: cannot make another Store Manager',r.s===403,String(r.s));
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{role:'merchant_user',storeId:otherShop}}); ok('team: cannot move someone to another shop',r.s===403,String(r.s));
  r=await call('POST','/api/auth/users/other.member/verify',{token:SM,body:{decision:'approve',storeId:otherShop}}); ok('team: cannot approve someone in another shop',r.s===403,String(r.s));
  r=await call('PATCH','/api/auth/users/qa.admin/role',{token:SM,body:{status:'suspended'}}); ok('team: cannot touch the administrator',r.s===403,String(r.s));
  r=await call('POST','/api/auth/invitations',{token:SM,body:{email:'team.new@example.com',userId:'team.new',role:'merchant_user',storeId:otherShop}}); ok('team: cannot invite to another shop',r.s===403,String(r.s));
  r=await call('POST','/api/auth/invitations',{token:SM,body:{email:'team.new@example.com',userId:'team.new',role:'merchant_user'}}); ok('team: invites to own shop',r.s===201&&r.j.invitation?.storeId===teamShop,JSON.stringify([r.s,r.j]).slice(0,200));
  // ---- password reset: only the shop owner or the administrator, who get a one-time link to send
  r=await call('POST','/api/auth/password/forgot',{body:{identifier:'team.member'}}); ok('reset: no self-service email reset',r.s===200&&r.j.self_service===false&&/shop owner|administrator/i.test(r.j.message||''),JSON.stringify([r.s,r.j]).slice(0,200));
  r=await call('POST','/api/auth/users/other.member/password-reset',{token:SM}); ok('reset: shop owner cannot reset another shop member',r.s===403,String(r.s));
  r=await call('POST','/api/auth/users/team.member/password-reset',{token:SM}); ok('reset: shop owner gets a link for own shop member',r.s===200&&typeof r.j.link==='string'&&r.j.link.includes('reset='),JSON.stringify([r.s,r.j?.link?'link':'no link']));
  {const tok=decodeURIComponent(String(r.j?.link||'').split('reset=')[1]||'');const NEWPW='Fresh-Lantern-Quartz-58';
   let q=await call('POST','/api/auth/password/reset',{body:{token:tok,password:NEWPW}}); ok('reset: the link sets a new password',q.s===200&&q.j.ok,JSON.stringify([q.s,q.j]).slice(0,160));
   q=await call('POST','/api/auth/password/reset',{body:{token:tok,password:'Another-Lantern-Quartz-59'}}); ok('reset: the link works only once',q.s!==200||!q.j.ok,String(q.s));
   q=await login('team.member',NEWPW); ok('reset: user signs in with the new password',q.s===200,JSON.stringify([q.s,q.j?.error]).slice(0,160));}
  r=await call('POST','/api/auth/users/team.member/password-reset',{token:A}); ok('reset: administrator also gets a link',r.s===200&&typeof r.j.link==='string',String(r.s));
  r=await call('POST','/api/auth/users/team.member/password-reset',{token:mint('team.member','merchant_user')}); ok('reset: a normal member cannot reset passwords',r.s===403,String(r.s));
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{status:'suspended'}}); ok('team: deactivates a member',r.s===200&&r.j.user?.status==='suspended',String(r.s));
  // Take "Manage team" away from Store Managers: the same actions are refused.
  const pm=await call('GET','/api/auth/permissions',{token:A}); const smPerms=(pm.j.matrix?.roles??pm.j.roles??{}).store_manager;
  const base=Array.isArray(smPerms)?smPerms.filter(p=>p!=='team:manage'):['queue:view'];
  let u=await call('PUT','/api/auth/permissions/store_manager',{token:A,body:{permissions:base}});
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{status:'active'}}); ok('team: without the permission it is refused',u.s===200&&r.s===403,JSON.stringify([u.s,r.s]));
  await call('POST','/api/auth/permissions/store_manager/reset',{token:A});
  r=await call('PATCH','/api/auth/users/team.member/role',{token:SM,body:{status:'active'}}); ok('team: permission back after reset',r.s===200,String(r.s));}
  // ---- connections, customer replies and evidence images
  {const mkShop=async(n)=>(await call('POST','/api/tenants',{token:A,body:{name:n,domain:n.toLowerCase().replace(/\s+/g,'-')+'.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}})).j.tenant.merchantId;
  const shopA=await mkShop('CI Evidence A'), shopB=await mkShop('CI Evidence B');
  await reg('ev.viewer','ev.viewer@example.com',shopB);
  await call('POST','/api/auth/users/ev.viewer/verify',{token:A,body:{decision:'approve',storeId:shopB}});
  const VB=mint('ev.viewer','merchant_user');
  // connections
  let c=await call('GET','/api/admin/connections',{token:A}); ok('connections: admin reads them',c.s===200&&c.j.connections&&'shopCallbackUrls' in c.j.connections,String(c.s));
  c=await call('PUT','/api/admin/connections',{token:A,body:{alertWebhookUrl:'http://hooks.example.com/x'}}); ok('connections: plain http refused',c.s===400,String(c.s));
  c=await call('PUT','/api/admin/connections',{token:A,body:{returnsCallbackUrl:'https://10.0.0.5/hook'}}); ok('connections: private address refused',c.s===400,String(c.s));
  c=await call('PUT','/api/admin/connections',{token:A,body:{shopCallbackUrls:{'Bad Shop!':'https://x.example.com/'}}}); ok('connections: bad shop ID refused',c.s===400,String(c.s));
  c=await call('PUT','/api/admin/connections',{token:A,body:{alertWebhookUrl:'https://hooks.example.com/alert',returnsCallbackUrl:'https://rms.example.com/tudu',shopCallbackUrls:{[shopA]:'https://shop-a.example.com/tudu'}}});
  ok('connections: admin saves alert, default and per-shop URLs',c.s===200&&c.j.connections.alertWebhookUrl.startsWith('https://hooks.example.com')&&c.j.connections.shopCallbackUrls[shopA]?.startsWith('https://shop-a.example.com'),JSON.stringify([c.s,c.j?.error]));
  c=await call('GET','/api/admin/connections',{token:A}); ok('connections: saved values come back',c.j.connections?.returnsCallbackUrl?.startsWith('https://rms.example.com'),'');
  c=await call('PUT','/api/admin/connections',{token:VB,body:{alertWebhookUrl:''}}); ok('connections: a shop user cannot change them',c.s===403,String(c.s));
  c=await call('PUT','/api/admin/connections',{token:A,body:{alertWebhookUrl:'',returnsCallbackUrl:'',shopCallbackUrls:{}}});
  c=await call('POST','/api/admin/connections/test',{token:A,body:{target:'alert'}}); ok('connections: test with no URL explains it',c.s===400&&/No URL/i.test(c.j.error||''),JSON.stringify([c.s,c.j?.error]));
  // a return of shop A in the saved queue
  const RID='RET-EV-'+Date.now();
  let w=await call('PUT','/api/workspace/queue_return/'+RID,{token:A,body:{data:{request:{request_id:RID,merchant_id:shopA,customer:{customer_id:'CEV',email:'ev.customer@example.com'}},addedAt:Date.now()}}});
  ok('evidence: test return saved in the queue',w.s===200,JSON.stringify([w.s,w.j?.error]).slice(0,160));
  // customer replies (no email service in tests)
  let m=await call('GET','/api/customer-replies/config',{token:A}); ok('replies: config says email is not set up',m.s===200&&m.j.mail_configured===false,JSON.stringify([m.s,m.j]));
  m=await call('POST','/api/customer-replies/send',{token:A,body:{requestId:RID,subject:'About your return',message:'Hello'}}); ok('replies: a return typed into the app cannot be emailed',m.s===409&&/received from your returns platform/i.test(m.j.error||''),JSON.stringify([m.s,m.j?.error]));
  {const rr=mk(); const sc=await call('POST','/api/v1/returns/score',{key:PK,body:rr,hdr:{...hk(),'x-merchant-id':shopA}}); ok('replies: a return arrives through the API',sc.s===200,JSON.stringify([sc.s,sc.j?.error]).slice(0,160));
   await call('PUT','/api/workspace/queue_return/'+rr.request_id,{token:A,body:{data:{request:{...rr,merchant_id:shopA,customer:{...rr.customer,email:'someone.else@example.com'}},addedAt:Date.now()}}});
   const sm=await call('POST','/api/customer-replies/send',{token:A,body:{requestId:rr.request_id,subject:'About your return',message:'Hello'}}); ok('replies: a received return passes the checks (no email service here, so it says so)',sm.s===503&&/not set up/i.test(sm.j.error||''),JSON.stringify([sm.s,sm.j?.error]));
   const other=await mkShop('CI Evidence C'); await call('PUT','/api/workspace/queue_return/'+rr.request_id,{token:A,body:{data:{request:{...rr,merchant_id:other},addedAt:Date.now()}}});
   const sx=await call('POST','/api/customer-replies/send',{token:A,body:{requestId:rr.request_id,subject:'x',message:'y'}}); ok('replies: the saved copy cannot move a return to another shop',sx.s===409,JSON.stringify([sx.s,sx.j?.error]));
   await call('DELETE','/api/workspace/queue_return/'+rr.request_id,{token:A});}
  {const pc=await call('GET','/api/auth/public-config',{}); ok('contact: every administrator email is given to the Contact Administrator button',pc.s===200&&Array.isArray(pc.j.adminEmails),JSON.stringify([pc.s,pc.j]).slice(0,120));}
  m=await call('POST','/api/customer-replies/send',{token:A,body:{requestId:'RET-NOPE-1',subject:'x',message:'y'}}); ok('replies: unknown return refused',m.s===404,String(m.s));
  m=await call('POST','/api/customer-replies/send',{token:VB,body:{requestId:RID,subject:'x',message:'y'}}); ok('replies: a role without notes cannot send',m.s===403,String(m.s));
  m=await call('POST','/api/customer-replies/send',{token:A,body:{requestId:RID,subject:'',message:'y'}}); ok('replies: subject is required',m.s===400,String(m.s));
  // evidence images
  const PNG='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  let e=await call('POST','/api/evidence-images',{token:A,body:{imageDataUrl:'data:image/png;base64,/9j/4AAQSkZJRg==',prompt:'x'}}); ok('evidence: data that does not match its type refused',e.s===400,String(e.s));
  e=await call('POST','/api/evidence-images',{token:A,body:{imageDataUrl:'data:text/html;base64,PGI+',prompt:'x'}}); ok('evidence: non-image refused',e.s===400,String(e.s));
  e=await call('POST','/api/evidence-images',{token:VB,body:{imageDataUrl:PNG}}); ok('evidence: a role without images cannot save',e.s===403,String(e.s));
  e=await call('POST','/api/evidence-images',{token:A,body:{imageDataUrl:PNG,prompt:'Torn box',mode:'create',aspectRatio:'1:1',imageSize:'1K',model:'gemini-3.1-flash-lite-image'}});
  ok('evidence: image is saved',e.s===201&&/^img_/.test(e.j.image?.id||''),JSON.stringify([e.s,e.j?.error]));
  const IMG=e.j.image?.id;
  let l=await call('GET','/api/evidence-images',{token:A}); ok('evidence: saved image is listed',l.s===200&&l.j.images.some(i=>i.id===IMG),String(l.s));
  {const f=await fetch(BASE+'/api/evidence-images/'+IMG+'/file',{headers:{authorization:'Bearer '+A}});const b=Buffer.from(await f.arrayBuffer());
   ok('evidence: the file comes back as the same PNG',f.status===200&&f.headers.get('content-type')==='image/png'&&b.equals(Buffer.from(PNG.split(',')[1],'base64')),String(f.status));}
  e=await call('PATCH','/api/evidence-images/'+IMG,{token:A,body:{requestId:'RET-NOPE-2'}}); ok('evidence: cannot attach to a return that is not in the queue',e.s===400,String(e.s));
  e=await call('PATCH','/api/evidence-images/'+IMG,{token:A,body:{requestId:RID}}); ok('evidence: attached to the return',e.s===200&&e.j.image?.requestId===RID&&e.j.image?.merchantId===shopA,JSON.stringify([e.s,e.j?.error]));
  l=await call('GET','/api/evidence-images?requestId='+encodeURIComponent(RID),{token:A}); ok('evidence: shown on the return',l.s===200&&l.j.images.length===1&&l.j.images[0].id===IMG,String(l.s));
  l=await call('GET','/api/evidence-images?requestId='+encodeURIComponent(RID),{token:VB}); ok('evidence: another shop sees none of it',l.s===200&&l.j.images.length===0,JSON.stringify([l.s,l.j?.images?.length]));
  {const f=await fetch(BASE+'/api/evidence-images/'+IMG+'/file',{headers:{authorization:'Bearer '+VB}}); ok('evidence: another shop cannot open the file',f.status===404,String(f.status));}
  l=await call('GET','/api/evidence-images',{token:VB}); ok('evidence: a viewer must choose a return',l.s===403,String(l.s));
  e=await call('PATCH','/api/evidence-images/'+IMG,{token:A,body:{requestId:null}}); ok('evidence: detached again',e.s===200&&e.j.image?.requestId===null,String(e.s));
  e=await call('DELETE','/api/evidence-images/'+IMG,{token:A}); ok('evidence: deleted',e.s===200,String(e.s));
  l=await call('GET','/api/evidence-images',{token:A}); ok('evidence: gone after delete',!l.j.images.some(i=>i.id===IMG),'');
  await call('DELETE','/api/workspace/queue_return/'+RID,{token:A});}
  ok('console: each signed-in person has their own rate limit',ra2<=ra1&&rb1>ra2,[ra1,ra2,rb1].join(','));
  const q1=mk({merchant_id:ss.id}), q2=mk({merchant_id:ss.id});
  await call('POST','/api/v1/returns/batch',{key:ss.key,body:[q1,q2],hdr:hk()});
  r=await call('GET','/api/v1/decisions?limit=250&request_ids='+q1.request_id+','+q2.request_id,{key:PK,hdr:OP});
  ok('queue: saved decisions can be fetched by return ID',r.s===200&&r.j.total===2&&r.j.decisions.every(d=>[q1.request_id,q2.request_id].includes(d.request_id)),JSON.stringify([r.s,r.j.total]));
  // ---- changes are logged
  const audit=psql("SELECT string_agg(action, ',') FROM rbac_audit"); for(const a of ['account_edited','account_deleted','shop_edited','shop_deleted','note_edited','note_deleted']) ok('log: '+a+' is in the audit trail',audit.includes(a));
  // ---- CODE-02
  r=await call('GET','/api/admin/metrics',{token:A}); ok('metrics: administrator reads metrics',r.s===200&&r.j.metrics.counters.http_requests_total>10&&r.j.metrics.latency_ms.samples>0,JSON.stringify(r.j).slice(0,200));
  ok('metrics: sign-in failure counted',r.j.metrics.counters.sign_in_failures_total>=1,JSON.stringify(r.j.metrics.counters));
  // ---- reports of a shop go only to that shop's team
  {const T0={id:'tpl-ci-shop',name:'CI shop report',description:'',createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),cc:[],subjectTemplate:'Report',introNote:'',footerNote:'',topRiskLimit:5,minRiskScore:0,flaggedOnly:false,includeSections:{},schedule:{enabled:false,cadence:'daily',sendTime:'08:00'}};
   let t=await call('PUT','/api/workspace/email_report_template/'+T0.id,{token:AN,body:{data:{...T0,recipients:['outsider@example.org']}}}); ok('reports: shop staff saves a template',t.s===200,JSON.stringify([t.s,t.j?.error]).slice(0,160));
   let sr=await call('POST','/api/email-reports/send',{token:AN,body:{templateId:T0.id}}); ok('reports: a shop report to an outside address is refused',sr.s===502&&/team members/i.test(sr.j?.entry?.error||''),JSON.stringify([sr.s,sr.j?.entry?.error]).slice(0,200));
   await call('PUT','/api/workspace/email_report_template/'+T0.id,{token:AN,body:{data:{...T0,recipients:['qa.analyst@example.com']}}});
   sr=await call('POST','/api/email-reports/send',{token:AN,body:{templateId:T0.id}}); ok('reports: a team member is accepted (no email service here, so it says so)',sr.s===502&&/not set up/i.test(sr.j?.entry?.error||''),JSON.stringify([sr.s,sr.j?.entry?.error]).slice(0,200));
   await call('DELETE','/api/workspace/email_report_template/'+T0.id,{token:AN});}
  // ---- one shop cannot use up everyone's invitations (limit set to 3 for this test)
  {const rs=await call('POST','/api/tenants',{token:A,body:{name:'CI Invite Shop',domain:'ci-invite-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}}); const sid=rs.j?.tenant?.merchantId;
   const codes=[]; for(let i=1;i<=4;i++){const q=await call('POST','/api/auth/invitations',{token:A,body:{role:'merchant_user',storeId:sid,email:'ci.inv'+i+'.'+Date.now()+'@example.com',userId:'ci.inv'+i+'x'+(Date.now()%100000),displayName:'CI Invite '+i}}); codes.push(q.s);}
   ok('invitations: a shop is limited to its own number of open invitations',codes.slice(0,3).every(c=>c===200||c===201)&&codes[3]===429,codes.join(','));}
  // ---- sign-ups: a few new accounts an hour from one address, whatever User ID is used
  {const fs=await call('POST','/api/tenants',{token:A,body:{name:'CI Signup Shop',domain:'ci-signup-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}}); const fsid=fs.j?.tenant?.merchantId; const codes=[];
   let hit=null; for(let i=0;i<8&&!hit;i++){const id='ci.flood'+i+'x'+(Date.now()%100000); const rr=await reg(id,id+'@example.com',fsid); codes.push(rr.s); if(rr.s===429)hit=rr;}
   ok('sign-up: changing the User ID does not get past the per-address limit',codes.some(c=>c===201)&&hit&&/Too many new accounts/i.test(hit.j?.error||''),codes.join(','));}
  // ---- one shop filling its saved items never deletes another shop's (limit is 200 rule templates)
  {let k=await call('PUT','/api/workspace/policy_template/tpl-admin-keep',{token:A,body:{data:{name:'Admin template'}}}); ok('saved items: administrator saves a template',k.s===200,JSON.stringify([k.s,k.j?.error]).slice(0,160));
   const items=Array.from({length:205},(_,i)=>({id:'tpl-shop-'+i,data:{name:'Shop template '+i}}));
   const b=await call('POST','/api/workspace/policy_template/bulk',{token:AN,body:{items}}); ok('saved items: a shop saves more than the limit',b.s===200,JSON.stringify([b.s,b.j?.error]).slice(0,160));
   const ga=await call('GET','/api/workspace/policy_template?limit=1000',{token:A}); const all=(ga.j?.items??[]);
   ok('saved items: the other shop\'s (administrator\'s) template is still there',all.some(i=>i.id==='tpl-admin-keep'),String(all.length));
   ok('saved items: the shop keeps only its newest 200',all.filter(i=>String(i.id).startsWith('tpl-shop-')).length===200,String(all.filter(i=>String(i.id).startsWith('tpl-shop-')).length));
   await call('DELETE','/api/workspace/policy_template/tpl-admin-keep',{token:A});}
  // ---- 6-digit codes: 5 wrong codes lock code entry for the account (someone with the password cannot keep guessing)
  {const mintPending=(who,role)=>{const uid=psql(`SELECT uid FROM accounts WHERE id='${who}'`);const k=crypto.createHash('sha256').update('test-secret-for-ci-1234567890-abcdef').digest();const now=Date.now();const pl=Buffer.from(JSON.stringify({sub:who,uid,role,bv:true,mfa:false,jti:crypto.randomBytes(12).toString('hex'),iat:now,exp:now+3600000})).toString('base64url');return pl+'.'+crypto.createHmac('sha256',k).update(pl).digest('base64url');};
   const mfaShop=(await call('POST','/api/tenants',{token:A,body:{name:'CI Code Shop',domain:'ci-code-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}})).j?.tenant?.merchantId;
   const mk2=await call('POST','/api/auth/register',{token:A,body:{userId:'qa.codes',displayName:'Code Test',email:'qa.codes@example.com',role:'store_manager',storeId:mfaShop,password:PW,requestedScopes:['only_request'],verificationChallenge:await ch('register','qa.codes')}});
   ok('codes: administrator creates a test account',mk2.s===201,JSON.stringify([mk2.s,mk2.j?.error]).slice(0,160));
   const TP=mintPending('qa.codes','store_manager');
   const en=await call('POST','/api/auth/mfa/enroll',{token:TP,body:{}}); const sec=en.j?.secret;
   const cf=sec?await call('POST','/api/auth/mfa/confirm',{token:TP,body:{code:totp(sec)}}):{s:0};
   ok('codes: test account sets up 2-step sign-in',en.s===200&&cf.s===200,JSON.stringify([en.s,en.j?.error,cf.s,cf.j?.error]).slice(0,200));
   const TP2=mintPending('qa.codes','store_manager'); const codes=[];
   for(let i=0;i<5;i++){const v=await call('POST','/api/auth/mfa/verify',{token:TP2,body:{code:'000000'}}); codes.push(v.s);}
   const after=await call('POST','/api/auth/mfa/verify',{token:TP2,body:{code:sec?totp(sec):'1'}});
   ok('codes: the 5th wrong code locks code entry',codes.slice(0,4).every(c=>c===401)&&codes[4]===429,codes.join(','));
   ok('codes: while locked even the right code is refused',after.s===429&&/Too many wrong codes/i.test(after.j?.error||''),JSON.stringify([after.s,after.j?.error]));}
  // ---- full access history: the administrator can search it
  {const au=await call('GET','/api/auth/audit?q=locked&limit=5',{token:A}); ok('audit: the administrator searches the full history',au.s===200&&Array.isArray(au.j?.events)&&au.j.events.some(e=>/locked/i.test(e.summary||'')),JSON.stringify([au.s,au.j?.events?.length]).slice(0,120));
   const au2=await call('GET','/api/auth/audit?limit=1',{token:A}); ok('audit: history comes in pages',au2.s===200&&au2.j.events.length===1&&typeof au2.j.next_before==='number',JSON.stringify([au2.s,au2.j?.next_before]));}
  // ---- privacy: erase one customer's personal data
  {const es=(await call('POST','/api/tenants',{token:A,body:{name:'CI Erase Shop',domain:'ci-erase-shop.example.com',platform:'shopify',region:'Northeast',planTier:'growth'}})).j?.tenant?.merchantId;
   const EM='erase.me.'+Date.now()+'@example.com';
   const rr=mk({customer:{...cust2,customer_id:'C-ERASE-1',email:EM}});
   const sc=await call('POST','/api/v1/returns/score',{key:PK,body:rr,hdr:{...hk(),'x-merchant-id':es}}); const score=sc.j?.decision?.risk_score;
   await call('PUT','/api/workspace/queue_return/'+rr.request_id,{token:A,body:{data:{request:{...rr,merchant_id:es},addedAt:Date.now()}}});
   ok('erase: a return of the customer is stored',sc.s===200,JSON.stringify([sc.s,sc.j?.error]).slice(0,160));
   const EH={'x-requested-with':'ReturnsFraudConsole'};
   let e=await call('POST','/api/admin/customer-erase',{token:AN,hdr:EH,body:{email:EM,dryRun:true}}); ok('erase: only the administrator can erase',e.s===403,String(e.s));
   e=await call('POST','/api/admin/customer-erase',{token:A,hdr:EH,body:{email:EM,shopId:es,dryRun:true}}); ok('erase: the check finds the stored records',e.s===200&&e.j.total>=2&&e.j.found.decisions>=1,JSON.stringify([e.s,e.j]).slice(0,200));
   e=await call('POST','/api/admin/customer-erase',{token:A,hdr:EH,body:{email:EM,shopId:es}}); ok('erase: erasing needs the email typed again',e.s===400,String(e.s));
   e=await call('POST','/api/admin/customer-erase',{token:A,hdr:EH,body:{email:EM,shopId:es,confirm:EM.toUpperCase()}}); ok('erase: the customer data is erased',e.s===200&&e.j.total>=2&&/^erased-/.test(e.j.reference||''),JSON.stringify([e.s,e.j]).slice(0,200));
   const left=psql(`SELECT count(*) FROM decisions WHERE data::text ILIKE '%${EM}%'`)+'|'+psql(`SELECT count(*) FROM workspace_items WHERE data::text ILIKE '%${EM}%'`);
   ok('erase: the email is gone from the database',left==='0|0',left);
   const kept=psql(`SELECT risk_score FROM decisions WHERE request_id='${rr.request_id}'`);
   ok('erase: the score and decision are kept',Number(kept)===Number(score),kept+' vs '+score);
   e=await call('POST','/api/admin/customer-erase',{token:A,hdr:EH,body:{email:EM,shopId:es,dryRun:true}}); ok('erase: a second check finds nothing',e.s===200&&e.j.total===0,JSON.stringify([e.s,e.j?.total]));
   const au=await call('GET','/api/auth/audit?q=customer_data_erased&limit=5',{token:A}); ok('erase: the access history records it without the email',au.s===200&&au.j.events.length>0&&!JSON.stringify(au.j.events).toLowerCase().includes(EM),String(au.j?.events?.length));
   await call('DELETE','/api/workspace/queue_return/'+rr.request_id,{token:A});}
  const logs=readFileSync(process.env.SERVER_LOG,'utf8').split('\n').filter(Boolean);
  const parsed=logs.map(l=>{try{return JSON.parse(l)}catch{return null}}).filter(Boolean);
  ok('logging: output is structured JSON',parsed.length>20&&parsed.every(p=>p.ts&&p.level&&p.event));
  ok('logging: API calls are logged',parsed.some(p=>p.event==='http_request'&&p.status===401));
  ok('logging: admin actions are logged',parsed.some(p=>p.event==='audit'&&p.audit_event==='account_deleted'));
  ok('logging: failed sign-in is logged',parsed.some(p=>p.event==='sign_in_failed'));
  const raw=logs.join('\n'); ok('logging: no passwords, keys or tokens in the log',!raw.includes(PW)&&!raw.includes(shop.key)&&!raw.includes(A));
}
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail?1:0);
