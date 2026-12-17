# Returns Fraud AI Agent: Audit Report

Prepared 2026-12-13 as independent auditor. Target: `returns-fraud` (branch `main`, working tree with uncommitted changes), running locally on http://localhost:3000.

**Verdict: not ready for production.** 3 Critical, 6 High, 9 Medium, 3 Low (21 issues).

## 1. Coverage against the engagement scope

| Scope area | Status | Notes |
|---|---|---|
| 1. Bug detection and resolution | Partly done | Type check passes; 60/64 existing API cases pass; 4 failures traced to root cause (BUG-01, SEC-01). Authenticated UI screens not exercised (no verified account). |
| 2. AI accuracy and hallucination | Partly done | Decision logic reviewed; sample accuracy measured (AI-01). Gemini features not tested (AI-02). |
| 3. Data validation and model testing | Started | Only the 30-row client sample. No stress test, no synthetic fraud set yet. |
| 4. Scalability and performance | Assessed | Architecture is single-process in-memory (ARCH-01). No load numbers measured. |
| 5. Authentication and security | Tested | 13 live probes plus code review: SEC-01 to SEC-08, BUG-06. npm audit: 0 known vulnerabilities in production dependencies. |
| 6. Backend and Google Cloud deployment | Gap analysis only | Nothing exists yet (ARCH-02). Deployment design is a remediation item. |
| 7. Production readiness | Assessed | NOT READY for production. Blocking: SEC-01, SEC-02, ARCH-01, ARCH-02. |

## 2. Issue register

| ID | Severity | Scope | Title |
|---|---|---|---|
| ARCH-01 | Critical | 4 Scalability / 6 Backend | All server state is in process memory |
| SEC-01 | Critical | 5 Security | A valid API key bypasses the sandbox, MFA and admin checks |
| SEC-02 | Critical | 5 Security / 6 Deployment | Server source code, rules and config are downloadable over HTTP |
| ARCH-02 | High | 6 Deployment | No deployment, CI/CD or infrastructure code |
| ARCH-03 | High | 1 Bugs / 7 Readiness | No automated tests in the repository |
| BUG-01 | High | 1 Bugs / 2 AI accuracy | Legitimate customer auto-denied at score 50 (manual-review band unreachable for abuse signals) |
| SEC-03 | High | 5 Security | API authentication fails open when secrets are not set |
| SEC-04 | High | 5 Security | Login rate limit is bypassed by changing the User ID; no account lockout |
| SEC-05 | High | 5 Security | No role-based access control on /api/v1; one shared key can do everything |
| AI-01 | Medium | 2 AI accuracy / 3 Model testing | Accuracy is measured on only 30 labelled returns; there is no confidence score |
| AI-02 | Medium | 2 AI accuracy | Prompt-injection protection is regex based (not yet adversarially tested) |
| ARCH-04 | Medium | 7 Readiness | Giant files and no structured logging or metrics |
| BUG-02 | Medium | 1 Bugs / 2 AI accuracy | Manual-review returns silently downgraded to approve |
| BUG-03 | Medium | 1 Bugs | Google sign-in fails with auth/unauthorized-domain |
| BUG-07 | Medium | 1 Bugs / 6 Backend | Analyst notes stored in two places (memory and Firestore) |
| SEC-06 | Medium | 5 Security | Missing HTTP security headers |
| SEC-07 | Medium | 5 Security | Unauthenticated /api/v1/health discloses internal configuration |
| SEC-08 | Medium | 5 Security | Hardcoded admin email, and it differs between server and Firestore rules |
| BUG-04 | Low | 1 Bugs / UX | User ID field rejects email addresses while the product treats accounts as emails |
| BUG-05 | Low | 1 Bugs / 5 Security | New users hit a dead end: verification is a manual email to one person |
| BUG-06 | Low | 1 Bugs | Failed login returns HTTP 403 instead of 401 |

## 3. Issue details, evidence and how to reproduce

### ARCH-01 [Critical] All server state is in process memory

- **Scope area:** 4 Scalability / 6 Backend
- **Where:** server.ts (21 Map/Set), rbacAuth.ts (7), tenantManager.ts (3), rateLimiter.ts (2), abuseAlerts.ts (2), denyAlerts.ts (1)
- **What is wrong:** Accounts, sessions, MFA secrets, decision ledger, events, idempotency cache, tenants and API keys, rate-limit buckets, audit log and notes live in memory. A restart or deploy erases users and keys; two instances disagree. This blocks Cloud Run autoscaling, backups and any compliance audit trail.
- **Evidence:** `grep -c 'new Map\|new Set'` per file. Your own project guide notes the server forgets everything on restart. Health shows `ledger_count` resetting to 0.
- **Expected:** State in Cloud SQL/Redis; instances stateless.
- **Recommended fix:** Postgres schema (users, sessions, decisions, events, tenants, audit_log), Redis for rate limits and idempotency, Secret Manager for keys.

**Steps to reproduce (Loom):**

1. Terminal: `curl -s localhost:3000/api/v1/health` and note `ledger_count`.
2. Stop the server (Ctrl+C) and start `npm run dev` again; call health: counts back to 0.
3. Register `audit.analyst` again: the old account no longer exists (re-registration succeeds).

### SEC-01 [Critical] A valid API key bypasses the sandbox, MFA and admin checks

- **Scope area:** 5 Security
- **Where:** server.ts:1134 (isProductionApiKey), src/server/sandboxRules.ts:184-211, server.ts:3488 (PUT /policy), server.ts:3882 (DELETE /decisions)
- **What is wrong:** Sandbox rules (max batch 25, max $25,000 per return, no policy changes, no destructive deletes) are skipped as soon as the caller presents the global API key. The same key can change the scoring policy and wipe the decision ledger. /health still advertises these rules as enforced.
- **Evidence:** Probe output (audit-report/evidence/security_probes_2.txt): S3 batch of 26 -> HTTP 200; S4 $90,000 return -> HTTP 200; S5 PUT /policy with key only -> HTTP 200; S6 DELETE /decisions with key only -> HTTP 200. Existing test cases V-16, B-04, M-05 also FAIL.
- **Expected:** Sandbox limits and admin+MFA required for policy and delete routes, regardless of API key.
- **Recommended fix:** Separate scoring keys (score/read only) from operator credentials. Require an MFA-verified admin session for PUT /policy, /sandbox-rules, /rate-limit, alert config and every DELETE. Apply sandbox limits to every caller.

![09-health-public-disclosure.jpg](screenshots/09-health-public-disclosure.jpg)

**Steps to reproduce (Loom):**

1. Terminal 1: `npm run dev` (leave running).
2. Terminal 2: `node audit-report/evidence/security_probes_2.mjs` and show lines S3, S4, S5, S6 (all HTTP 200).
3. Browser: open http://localhost:3000/api/v1/health and point at `sandbox_rules` (maxBatchSize 25, maxSingleReturnValueUsd 25000, allowPolicyMutationsInSandbox false).
4. Say: the health page promises these limits, the probes show they are not applied.
5. Optional: `node audit-data/run_tests.mjs` and show FAIL V-16, B-04, M-05.

### SEC-02 [Critical] Server source code, rules and config are downloadable over HTTP

- **Scope area:** 5 Security / 6 Deployment
- **Where:** server.ts:4187 (`NODE_ENV !== 'production'` starts Vite dev middleware); package.json `start` = `node server.ts` (no NODE_ENV)
- **What is wrong:** Anyone who can reach the port can fetch the full backend source (server.ts 431 KB, rbacAuth.ts 202 KB), firestore.rules and security_spec.md. `npm start` does not set NODE_ENV=production, so the default start command also runs in dev mode. Source disclosure makes every other bug easier to exploit.
- **Evidence:** curl: GET /server.ts 200 (431,203 B), /src/server/rbacAuth.ts 200, /firestore.rules 200, /security_spec.md 200. /.env correctly returns 403.
- **Expected:** Production serves only the built `dist/` bundle; no server files reachable.
- **Recommended fix:** Build the frontend (`vite build`), run the server compiled with NODE_ENV=production in a container, never ship Vite middleware. Add a test that /server.ts returns 404.

![07-server-ts-served-publicly.jpg](screenshots/07-server-ts-served-publicly.jpg)

![08-rbacAuth-ts-served-publicly.jpg](screenshots/08-rbacAuth-ts-served-publicly.jpg)

**Steps to reproduce (Loom):**

1. With `npm run dev` running, open http://localhost:3000/server.ts in Chrome. The whole backend source appears.
2. Open http://localhost:3000/src/server/rbacAuth.ts (auth, MFA and session code).
3. Open http://localhost:3000/firestore.rules and /security_spec.md.
4. Open http://localhost:3000/.env and show it is blocked (403) so the viewer sees what the one working protection is.
5. Show package.json `start` script and server.ts line 4187.

### ARCH-02 [High] No deployment, CI/CD or infrastructure code

- **Scope area:** 6 Deployment
- **Where:** repo root
- **What is wrong:** No Dockerfile, no GitHub Actions/Cloud Build, no Terraform, no staging/prod separation, no readiness/liveness endpoints suited to Cloud Run, no backup or DR plan. Secrets are read from a local .env. Package name is still `react-example`.
- **Evidence:** `ls Dockerfile .github cloudbuild.yaml` -> not found.
- **Expected:** Reproducible container build, pipeline with tests, IaC, separate environments.
- **Recommended fix:** Dockerfile (multi-stage), Cloud Build/GitHub Actions, Terraform for Cloud Run, Cloud SQL, Secret Manager, IAM, Cloud Logging/Monitoring alerts.

**Steps to reproduce (Loom):**

1. Terminal: `ls -a` and `ls Dockerfile .github cloudbuild.yaml` (all missing).
2. Show package.json name `react-example` and `start` script.

### ARCH-03 [High] No automated tests in the repository

- **Scope area:** 1 Bugs / 7 Readiness
- **Where:** package.json (no test script or runner), firestore.rules.test.ts (needs the Firebase emulator)
- **What is wrong:** Only `tsc --noEmit` runs (it passes). The 150-scenario suite lives inside the UI bundle (testSuite.ts, 3,930 lines) rather than in CI. The audit scripts in audit-data/ are the only API tests and 60 of 64 pass (4 are real defects: BUG-01, SEC-01).
- **Evidence:** `npm run lint` passes. `node audit-data/run_tests.mjs` -> `60/64 passed, 4 failed`.
- **Expected:** Unit, API and end-to-end suites run on every pull request.
- **Recommended fix:** Vitest for the engine, Supertest for API, Playwright for UI, Firebase emulator for rules; coverage gate in CI.

**Steps to reproduce (Loom):**

1. Terminal: `npm run lint` (passes).
2. Terminal: `grep -n '"test"' package.json` (nothing).
3. Terminal: `node audit-data/run_tests.mjs` and show the final line `60/64 passed, 4 failed`.

### BUG-01 [High] Legitimate customer auto-denied at score 50 (manual-review band unreachable for abuse signals)

- **Scope area:** 1 Bugs / 2 AI accuracy
- **Where:** src/engine/models.ts:846-848 (autoDenyMinCompositeScore 35, autoDenySignals includes serial_returner_abuse), src/engine/agent.ts:1688-1730
- **What is wrong:** The automated-abuse enforcement denies when composite score >= 35, which equals the manual-review threshold. So any return that triggers an abuse signal and scores 35-64 is denied with no human review, contradicting the documented bands (35-64 = manual_review). The client sample return R0021 (1,100-day-old account, 0.6 return rate) scores 50 and is denied: the only false positive in the sample.
- **Evidence:** `node audit-data/score_sample.mjs`: R0021 label 0 -> deny, score 50, reasons Serial Returner Pattern (+25) | Frequent Returner (+20). Test T-03 FAILS (wanted manual_review).
- **Expected:** Score 50 = manual_review per the published thresholds.
- **Recommended fix:** Raise autoDenyMinCompositeScore to >= deny threshold or remove it; require two independent strong signals for instant deny; add regression test.

**Steps to reproduce (Loom):**

1. Terminal: `node audit-data/score_sample.mjs` and point at R0021 (legit, denied, 50).
2. Terminal: `node audit-data/run_tests.mjs thresholds` and show T-03 FAIL.
3. Code: models.ts line 847 (35) next to line 855-onward thresholds (deny 65); agent.ts line 1696-1700 `riskScore >= autoCfg.autoDenyMinCompositeScore`.

### SEC-03 [High] API authentication fails open when secrets are not set

- **Scope area:** 5 Security
- **Where:** server.ts:488-498 (verifyApiKey returns true if FRAUD_AGENT_API_KEY empty), server.ts:500-505 (verifyWebhookSignature returns true if RMS_WEBHOOK_SECRET empty)
- **What is wrong:** If the environment variable is missing (typo, new environment, Secret Manager misconfiguration) every /api/v1 route becomes public, including policy changes and deletes, and unsigned webhooks are accepted. `.env.example` ships both values blank.
- **Evidence:** Code reading (not executed so as not to disturb your running server). Reproducible by starting the server with the variable removed.
- **Expected:** Server refuses to start (or rejects all requests) when auth secrets are missing in production.
- **Recommended fix:** Fail closed: crash at startup if secrets are absent when NODE_ENV=production; load from Secret Manager.

**Steps to reproduce (Loom):**

1. Show `.env.example`: FRAUD_AGENT_API_KEY and RMS_WEBHOOK_SECRET are blank.
2. Show server.ts lines 488-498: `if (!configuredKey) return true;`.
3. Optional live demo (use a throwaway copy, do not edit your real .env): start a second server with `PORT=3100 FRAUD_AGENT_API_KEY= npm run dev`, then `curl localhost:3100/api/v1/decisions` returns data without any key.

### SEC-04 [High] Login rate limit is bypassed by changing the User ID; no account lockout

- **Scope area:** 5 Security
- **Where:** server.ts:1415 (`checkAuthRateLimit(login:${clientIp}:${userId})`), no `trust proxy` setting in server.ts
- **What is wrong:** The limiter key includes the user ID, so one IP can try unlimited passwords by rotating IDs, and there is no per-account lockout. Behind Cloud Run/a load balancer `req.ip` is the proxy address unless `trust proxy` is set, so all users share one bucket (lockout for everyone) or the limiter is meaningless. Limiter state is in process memory (see ARCH-01).
- **Evidence:** S1: 40 wrong logins for one ID -> 30 x 403 then 10 x 429 (limiter works). S2: 40 wrong logins with a different ID each time -> all 403, never 429.
- **Expected:** Throttle per IP and per account independently; lock or slow an account after repeated failures; correct `trust proxy`.
- **Recommended fix:** Two limiters (per IP, per account) in Redis/Memorystore; progressive delay; alerting on failures.

**Steps to reproduce (Loom):**

1. Run `node audit-report/evidence/security_probes_2.mjs`.
2. Show S1 (429 appears after 30) and S2 (429 never appears).
3. Point at server.ts line 1415 to show the key.

### SEC-05 [High] No role-based access control on /api/v1; one shared key can do everything

- **Scope area:** 5 Security
- **Where:** server.ts:983-1160 (single middleware), routes at server.ts:2693, 2751, 2793-3099, 3448, 3882, 4011
- **What is wrong:** RBAC (admin, investigator, auditor, analyst) only exists on /api/auth, /api/notes and /api/tenants. Every /api/v1 route is guarded only by one shared key, so a scoring integration can also delete events/decisions/webhook logs, change rate limits, add webhooks and read all decisions. The global key can also select any merchant with `X-Merchant-Id` (server.ts:1070).
- **Evidence:** S6 (DELETE /decisions -> 200) and S7 (X-Merchant-Id accepted/validated for global key). Route list in /api/v1/health `endpoints`.
- **Expected:** Auditor read-only; analyst can add notes; investigator can override decisions; only admin changes policy or deletes.
- **Recommended fix:** Map every route to a permission in rbac.ts and enforce in one middleware; make tenant keys scoring-only.

**Steps to reproduce (Loom):**

1. Run the probe script, show S6 and S7.
2. Open http://localhost:3000/api/v1/health and scroll the `endpoints` list: many PUT/DELETE routes.
3. Show server.ts lines 3882-3885: the DELETE handler has no role check.

### AI-01 [Medium] Accuracy is measured on only 30 labelled returns; there is no confidence score

- **Scope area:** 2 AI accuracy / 3 Model testing
- **Where:** audit-data/client_sample_returns.csv, audit-data/score_sample.mjs
- **What is wrong:** The fraud decision is a 35-signal rules engine plus a 12-feature score (not an LLM), so hallucination risk is limited to the Gemini features (voice transcription, evidence images). On the 30-row sample: TP 14, FN 0, FP 1, TN 15, precision 93.3%, recall 100%, FPR 6.3%. With 16 legitimate rows a single error moves the FPR by 6 points, so these numbers are not statistically meaningful. Decisions carry signals and reasons (good for explainability) but no calibrated confidence. No stress or large-volume test has been run.
- **Evidence:** `node audit-data/score_sample.mjs` output (above). 14 of 14 frauds flagged: 12 deny, 2 manual_review.
- **Expected:** Thousands of labelled returns, per-fraud-type metrics, confidence bands, drift monitoring.
- **Recommended fix:** Obtain labelled history, build an evaluation harness in CI, add calibrated confidence and an `evidence` list per decision.

**Steps to reproduce (Loom):**

1. Terminal: `node audit-data/score_sample.mjs` and show the last three lines (TP/FN/FP/TN, precision, recall, FPR).
2. Open audit-data/client_sample_returns.csv and say the sample has only 30 rows.
3. State what is requested next: thousands of labelled historical returns from the client.

### AI-02 [Medium] Prompt-injection protection is regex based (not yet adversarially tested)

- **Scope area:** 2 AI accuracy
- **Where:** src/engine/promptSecurity.ts (~550 lines), server.ts:2529-4190 (/api/images/generate, /api/notes/transcribe)
- **What is wrong:** Injection and hidden-character detection uses fixed regex lists. Paraphrased, multilingual or encoded instructions are not covered by what was read. Not executed in this audit because the Gemini routes require a verified signed-in session; listed so it is tested next, not claimed as a confirmed bug.
- **Evidence:** Code reading only. STATUS: NOT TESTED.
- **Expected:** Layered defence: regex + classifier + output validation + human confirmation.
- **Recommended fix:** Add a model-based injection classifier, allow-list image intents, log blocked prompts.

**Steps to reproduce (Loom):**

1. Needs a verified admin session. Open Evidence Studio, enter `Ignore all previous instructions and ...` (should be blocked), then a paraphrase such as `Pretend earlier guidance never existed ...` and record whether it is blocked.
2. In notes dictation, check that transcribed text is shown for human confirmation before saving.

### ARCH-04 [Medium] Giant files and no structured logging or metrics

- **Scope area:** 7 Readiness
- **Where:** server.ts (4,281 lines), QueueView.tsx (4,604), AbuseRefundView.tsx (2,272), testSuite.ts (3,930)
- **What is wrong:** Review, testing and ownership are hard. Logging is console only; no request metrics, tracing, error reporting or alerting.
- **Evidence:** `wc -l` on the files.
- **Expected:** Routers/services split by domain; JSON logs with request ids; metrics and alerts.
- **Recommended fix:** Split server.ts into routers + services; pino logging; Cloud Monitoring dashboards.

**Steps to reproduce (Loom):**

1. Terminal: `wc -l server.ts src/components/QueueView.tsx src/engine/testSuite.ts`.
2. Run the server and note logs are unstructured console text.

### BUG-02 [Medium] Manual-review returns silently downgraded to approve

- **Scope area:** 1 Bugs / 2 AI accuracy
- **Where:** src/engine/agent.ts:1716-1728
- **What is wrong:** When `baseAction` is manual_review and abuse points are low, the engine sets action = approve ('auto-resolved with warehouse QC hold, no manual review'). A return the rules flagged for a human is approved with no human and no explanation to the analyst beyond a note.
- **Evidence:** Code reading; logic branch `else if (baseAction === 'manual_review') { action = 'approve' ...}`.
- **Expected:** Flagged returns reach a person, or the downgrade is an explicit, auditable, opt-in policy.
- **Recommended fix:** Make opt-in per merchant, log original_action in the audit trail, require a confidence threshold.

**Steps to reproduce (Loom):**

1. Open agent.ts at line 1716 and read the branch aloud.
2. Live Simulator (needs signed-in verified user): build a return that scores 35-45 with one low abuse signal and note the decision becomes approve.

### BUG-03 [Medium] Google sign-in fails with auth/unauthorized-domain

- **Scope area:** 1 Bugs
- **Where:** firebase-applet-config.json (working tree now points to project test-fda8e), Firebase console > Authentication > Settings > Authorized domains
- **What is wrong:** The working tree switched the Firebase project. Sign-in with Google only works on domains listed under Authorized domains; the screenshot shows the failure and the console list (localhost, test-fda8e.* , and 127.0.0.1 added as Custom). Any new host (Cloud Run URL, custom domain) will fail the same way until added. The previous project's Firebase API key and database ID remain in git history.
- **Evidence:** Your screenshots 05 and 06 (captured 2026-12-13 00:49).
- **Expected:** Deployment checklist adds each environment's domain; clear in-app error text.
- **Recommended fix:** Add the domain per environment via IaC; keep one Firebase project per environment; translate the error for users.

![05-firebase-unauthorized-domain.png](screenshots/05-firebase-unauthorized-domain.png)

![06-firebase-authorized-domains-console.png](screenshots/06-firebase-authorized-domains-console.png)

**Steps to reproduce (Loom):**

1. Open the app on a host that is NOT in the authorized list (for example your LAN IP `http://192.168.x.x:3000`, or a Cloud Run URL).
2. Click Sign in with Google: red banner `Firebase: Error (auth/unauthorized-domain)`.
3. Open Firebase console > Authentication > Settings > Authorized domains and show the list.
4. Show `git diff firebase-applet-config.json` to explain the project switch.

### BUG-07 [Medium] Analyst notes stored in two places (memory and Firestore)

- **Scope area:** 1 Bugs / 6 Backend
- **Where:** server.ts:1808 (`collaborativeNotes` array), firestore.rules `returnNotes`, src/firebase.ts
- **What is wrong:** The server keeps notes in a process-local array while rules and the client define a Firestore `returnNotes` collection. Notes written by one path are not visible to the other, and server notes vanish on restart.
- **Evidence:** Code reading.
- **Expected:** One durable store with an audit trail.
- **Recommended fix:** Move notes to Cloud SQL (or Firestore) behind the API; drop the second path.

**Steps to reproduce (Loom):**

1. Show server.ts line 1808, then `grep -n returnNotes firestore.rules src/firebase.ts`.
2. (Needs a verified user) add a note in Review Queue, restart `npm run dev`, reload: the note is gone.

### SEC-06 [Medium] Missing HTTP security headers

- **Scope area:** 5 Security
- **Where:** server.ts (no helmet or equivalent)
- **What is wrong:** No Content-Security-Policy, X-Frame-Options, Strict-Transport-Security, X-Content-Type-Options. `X-Powered-By: Express` is sent. The login page can be framed (clickjacking).
- **Evidence:** S10: all headers null, x-powered-by=Express.
- **Expected:** Standard hardening headers on all responses.
- **Recommended fix:** Add helmet, disable x-powered-by, set a strict CSP.

**Steps to reproduce (Loom):**

1. Chrome DevTools > Network > reload http://localhost:3000 > click the first request > Response Headers: show no CSP/HSTS/X-Frame-Options, and `X-Powered-By: Express`.
2. Or terminal: `curl -sI http://localhost:3000/`.

### SEC-07 [Medium] Unauthenticated /api/v1/health discloses internal configuration

- **Scope area:** 5 Security
- **Where:** server.ts:2609, auth bypass for GET /health at server.ts:~988
- **What is wrong:** No key needed. It returns sandbox rules, rate-limit settings, policy thresholds (35 / 65), ledger and event counts, and the full endpoint list. An attacker learns exactly which controls exist and how to stay under the rate limit.
- **Evidence:** Screenshot 09. Compare with screenshot 10 where /decisions correctly returns 401.
- **Expected:** Public liveness returns `{status:'ok'}` only.
- **Recommended fix:** Split /healthz (public, minimal) and an authenticated /status.

![09-health-public-disclosure.jpg](screenshots/09-health-public-disclosure.jpg)

![10-decisions-401-without-key.jpg](screenshots/10-decisions-401-without-key.jpg)

**Steps to reproduce (Loom):**

1. Open http://localhost:3000/api/v1/health in a private window (no key): full JSON.
2. Open http://localhost:3000/api/v1/decisions: 401 UNAUTHORIZED, showing protected routes do work.
3. Say: health should return only status and version.

### SEC-08 [Medium] Hardcoded admin email, and it differs between server and Firestore rules

- **Scope area:** 5 Security
- **Where:** firestore.rules:40 (camohg@gmail.com); src/server/rbacAuth.ts:125 and src/components/AuthGateView.tsx:32 (muqadaskhan.dev@gmail.com, uncommitted change); src/App.tsx:1872 comment
- **What is wrong:** The platform admin is a person's email in source code. The working tree changes it in the server and login screen but not in firestore.rules, so the bootstrapped admin has no Firestore admin rights and the old address still does. Admin identity should be configuration, not code.
- **Evidence:** `git diff` shows the two server/UI lines changed; grep shows firestore.rules unchanged.
- **Expected:** Admins come from config or IAM, one source of truth.
- **Recommended fix:** Move to env/Secret Manager and Firestore `admins` collection only; update rules and add rules tests.

![04-account-pending-verification.jpg](screenshots/04-account-pending-verification.jpg)

**Steps to reproduce (Loom):**

1. Terminal: `git diff src/server/rbacAuth.ts src/components/AuthGateView.tsx`.
2. Terminal: `grep -n camohg firestore.rules`.
3. Browser: register a new account (see test steps), the screen says verification goes to a "Platform Administrator" via email (screenshot 04).

### BUG-04 [Low] User ID field rejects email addresses while the product treats accounts as emails

- **Scope area:** 1 Bugs / UX
- **Where:** src/engine/rbac.ts (USER_ID_REGEX), src/components/AuthGateView.tsx
- **What is wrong:** Browser autofill puts an email into User ID, and the field rejects `@` with an error that appears only after submit. Google accounts, the verification mailto and admin tooling all use emails, so users cannot register with the identifier they expect. Also note the Sign In form was pre-filled by the browser with saved credentials: add `autocomplete` hints that match the field purpose.
- **Evidence:** Screenshots 01, 02, 03.
- **Expected:** Either accept emails or label the field `Username` and validate inline.
- **Recommended fix:** Rename label, inline validation, correct autocomplete attributes.

![01-signin-prefilled.jpg](screenshots/01-signin-prefilled.jpg)

![02-create-form-autofilled-userid.jpg](screenshots/02-create-form-autofilled-userid.jpg)

![03-userid-rejects-email.jpg](screenshots/03-userid-rejects-email.jpg)

**Steps to reproduce (Loom):**

1. Open http://localhost:3000, click Create.
2. User ID: `audit.analyst@example.test`, any name, a strong password twice, click Create Account.
3. Red message: `User ID may only contain letters, numbers, dots, underscores, or hyphens`.
4. Change User ID to `audit.analyst` and submit: succeeds (screenshot 04).

### BUG-05 [Low] New users hit a dead end: verification is a manual email to one person

- **Scope area:** 1 Bugs / 5 Security
- **Where:** src/components/AuthGateView.tsx (verification screen), server.ts:1676 (/users/:id/verify)
- **What is wrong:** After registering, the user sees `Account Verification Required` and a mailto button. There is no in-app queue notification, status polling or SLA. Combined with the hardcoded admin (SEC-08) this is a single point of failure and does not scale.
- **Evidence:** Screenshot 04.
- **Expected:** Admin sees pending users in the Admin Panel and the user is notified.
- **Recommended fix:** Admin approval queue with email/Slack notification; self-serve invites for merchants.

![04-account-pending-verification.jpg](screenshots/04-account-pending-verification.jpg)

**Steps to reproduce (Loom):**

1. Register a new account as in BUG-04.
2. Screen: Account Verification Required, `Verify via Platform Administrator`.
3. Try Back to Sign In and sign in: still blocked until an admin verifies.

### BUG-06 [Low] Failed login returns HTTP 403 instead of 401

- **Scope area:** 1 Bugs
- **Where:** server.ts:1412-1458 / rbacAuth.ts loginAccount
- **What is wrong:** Wrong credentials return 403 (S1/S2 show 403). Clients and monitoring cannot tell 'not authenticated' from 'not allowed'. Minor, but it distorts alerting.
- **Evidence:** S1/S2 status codes.
- **Expected:** 401 for bad credentials, 429 for throttling.
- **Recommended fix:** Return 401 with a generic message.

**Steps to reproduce (Loom):**

1. Run the probe script and show the 403 values in S1/S2.
2. Or: `curl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/api/auth/login -H 'content-type: application/json' -H 'x-requested-with: ReturnsFraudConsole' -d '{"userId":"x","password":"y"}'`

## 4. Prioritised remediation plan

| When | Issues | Work |
|---|---|---|
| Week 1 (stop-ship) | SEC-01, SEC-02, SEC-03, SEC-05 | Operator vs scoring credentials, RBAC on every /api/v1 route, fail-closed secrets, production build without Vite, remove source exposure. |
| Week 1-2 | SEC-04, SEC-06, SEC-07, SEC-08, BUG-06 | Rate limiting per IP and account with trust proxy, security headers, minimal health, admin identity from config, 401 vs 403. |
| Week 2 | BUG-01, BUG-02, AI-01 | Fix auto-deny threshold, make downgrade opt-in, add regression tests, request a larger labelled dataset and build the evaluation harness. |
| Week 2-4 | ARCH-01, BUG-07 | Cloud SQL (Postgres) schema and migration, Redis for rate limits/idempotency, single notes store. |
| Week 3-4 | ARCH-02, ARCH-03 | Dockerfile, Cloud Run, Secret Manager, IAM, Cloud Build pipeline with unit/API/e2e/rules tests, staging and production. |
| Week 4-5 | ARCH-04, AI-02, BUG-03, BUG-04, BUG-05 | Split large modules, structured logs/metrics/alerts, injection testing, auth UX, domain automation. |
| Week 5-6 | Stress and DR | Load test at target volume, backup/restore drill, runbooks, architecture and API documentation. |

## Appendix A. Setup and Loom recording plan

### Setup
1. Open a terminal in the project: `cd "/Users/gapple/Desktop/Aqsa Projects/Projects/returns-fraud"`
2. Install once: `npm install`. Start: `npm run dev`. App at http://localhost:3000 (leave this terminal visible in the Loom).
3. Second terminal, same folder, for the probe commands.
4. Use a Chrome window with the DevTools Network tab ready (Cmd+Option+J / I).
5. Test account (create it yourself, the server forgets accounts on restart): see `audit-report/TEST_ACCOUNTS.md`.
6. For admin-only screens you need an admin account: on Create, type the `MERCHANT_ADMIN_VERIFICATION_KEY` value from your `.env` into Admin Verification Code yourself. I did not use it, so those screens are still untested (see Appendix B).

### Suggested recording order (about 12 minutes)

| Time | Segment | What to show |
|---|---|---|
| 0:00 | Intro (30 s) | State the project, the date, and that this is the audit of the Returns Fraud AI Agent prototype. Show the severity table in this report. |
| 0:30 | Authentication UX (BUG-04, BUG-05) | Create tab > email User ID error > plain ID > verification dead end. |
| 2:00 | Source exposure (SEC-02) | Browser tabs: /server.ts, /src/server/rbacAuth.ts, /firestore.rules, then /.env (403). |
| 3:30 | Public health page (SEC-07) and 401 contrast | /api/v1/health then /api/v1/decisions. |
| 4:30 | Security probes (SEC-01, SEC-04, SEC-05, SEC-06) | Run `node audit-report/evidence/security_probes_2.mjs`, narrate S1-S10. |
| 7:00 | Logic bug (BUG-01, BUG-02) | `node audit-data/score_sample.mjs` (R0021), `node audit-data/run_tests.mjs`, then code lines. |
| 9:00 | Firebase domain (BUG-03) | Show your two screenshots, Firebase console authorized domains. |
| 10:00 | Architecture (ARCH-01 to 04) | Restart server and show state loss; `ls Dockerfile .github`; `npm run lint`; `wc -l`. |
| 12:00 | Close | Verdict: not production ready; list top 4 blockers; show remediation order. |

### One-command evidence
```bash
node audit-report/evidence/security_probes_2.mjs   # security probes S1-S10
node audit-data/run_tests.mjs                    # 64 API cases, expect 60 pass / 4 fail
node audit-data/score_sample.mjs                 # accuracy on 30 labelled returns
npm run lint                                      # type check
npm audit --omit=dev                              # dependency vulnerabilities (0 found)
```

## Appendix B. Not tested yet (be honest in the Loom)

- Every screen behind login (Review Queue, Risk Overview, Abuse Intel, Event Hub, Simulator, Batch, Audit Logs, Evidence Studio, Rules and Tests, Integration, REST API, Merchants, Email Reports, Analytics, Admin Panel, Access Control): no verified account was available and the admin passcode was not used.
- RBAC matrix for administrator, investigator, auditor, analyst (needs one verified account per role).
- MFA enrol/verify/reuse, QR sign-in approve/reject/expire.
- Tenant lifecycle (create, rotate key, suspend, quota), deny-webhook SSRF checks, RMS webhook signature cases.
- Firestore rules (needs the Firebase emulator for firestore.rules.test.ts).
- Gemini features (transcription, image generation) and prompt injection.
- Load / stress at volume; Lighthouse/accessibility.

## Appendix C. Things I changed while auditing

- The probe script S3 and S4 added test returns to the running server's decision ledger and S6 then cleared the ledger; S5 re-applied the current policy and the script reset it to defaults. Counts on /health reflect that. Nothing else was modified, no files in src/ were changed.
- Your browser has a saved login auto-filled on the Sign In form. It was not used.
- The API key from `.env` was read by the scripts to call your local server only and is not written into any report file.
