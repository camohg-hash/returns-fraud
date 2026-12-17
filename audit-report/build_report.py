#!/usr/bin/env python3
"""Builds audit-report/Returns_Fraud_Audit_Report.md and .html (HTML embeds screenshots, print to PDF).
Run: python3 audit-report/build_report.py
"""
import base64, html, os

HERE = os.path.dirname(os.path.abspath(__file__))
SS = "screenshots/"

# ---------------------------------------------------------------- issues
# sev: Critical/High/Medium/Low ; scope: maps to the 7 scope areas in the engagement brief
ISSUES = [
 dict(id="SEC-01", sev="Critical", scope="5 Security", title="A valid API key bypasses the sandbox, MFA and admin checks",
  where="server.ts:1134 (isProductionApiKey), src/server/sandboxRules.ts:184-211, server.ts:3488 (PUT /policy), server.ts:3882 (DELETE /decisions)",
  what="Sandbox rules (max batch 25, max $25,000 per return, no policy changes, no destructive deletes) are skipped as soon as the caller presents the global API key. The same key can change the scoring policy and wipe the decision ledger. /health still advertises these rules as enforced.",
  evidence="Probe output (audit-report/evidence/security_probes_2.txt): S3 batch of 26 -> HTTP 200; S4 $90,000 return -> HTTP 200; S5 PUT /policy with key only -> HTTP 200; S6 DELETE /decisions with key only -> HTTP 200. Existing test cases V-16, B-04, M-05 also FAIL.",
  shots=["09-health-public-disclosure.jpg"],
  steps=["Terminal 1: `npm run dev` (leave running).",
         "Terminal 2: `node audit-report/evidence/security_probes_2.mjs` and show lines S3, S4, S5, S6 (all HTTP 200).",
         "Browser: open http://localhost:3000/api/v1/health and point at `sandbox_rules` (maxBatchSize 25, maxSingleReturnValueUsd 25000, allowPolicyMutationsInSandbox false).",
         "Say: the health page promises these limits, the probes show they are not applied.",
         "Optional: `node audit-data/run_tests.mjs` and show FAIL V-16, B-04, M-05."],
  expected="Sandbox limits and admin+MFA required for policy and delete routes, regardless of API key.",
  fix="Separate scoring keys (score/read only) from operator credentials. Require an MFA-verified admin session for PUT /policy, /sandbox-rules, /rate-limit, alert config and every DELETE. Apply sandbox limits to every caller."),
 dict(id="SEC-02", sev="Critical", scope="5 Security / 6 Deployment", title="Server source code, rules and config are downloadable over HTTP",
  where="server.ts:4187 (`NODE_ENV !== 'production'` starts Vite dev middleware); package.json `start` = `node server.ts` (no NODE_ENV)",
  what="Anyone who can reach the port can fetch the full backend source (server.ts 431 KB, rbacAuth.ts 202 KB), firestore.rules and security_spec.md. `npm start` does not set NODE_ENV=production, so the default start command also runs in dev mode. Source disclosure makes every other bug easier to exploit.",
  evidence="curl: GET /server.ts 200 (431,203 B), /src/server/rbacAuth.ts 200, /firestore.rules 200, /security_spec.md 200. /.env correctly returns 403.",
  shots=["07-server-ts-served-publicly.jpg","08-rbacAuth-ts-served-publicly.jpg"],
  steps=["With `npm run dev` running, open http://localhost:3000/server.ts in Chrome. The whole backend source appears.",
         "Open http://localhost:3000/src/server/rbacAuth.ts (auth, MFA and session code).",
         "Open http://localhost:3000/firestore.rules and /security_spec.md.",
         "Open http://localhost:3000/.env and show it is blocked (403) so the viewer sees what the one working protection is.",
         "Show package.json `start` script and server.ts line 4187."],
  expected="Production serves only the built `dist/` bundle; no server files reachable.",
  fix="Build the frontend (`vite build`), run the server compiled with NODE_ENV=production in a container, never ship Vite middleware. Add a test that /server.ts returns 404."),
 dict(id="SEC-03", sev="High", scope="5 Security", title="API authentication fails open when secrets are not set",
  where="server.ts:488-498 (verifyApiKey returns true if FRAUD_AGENT_API_KEY empty), server.ts:500-505 (verifyWebhookSignature returns true if RMS_WEBHOOK_SECRET empty)",
  what="If the environment variable is missing (typo, new environment, Secret Manager misconfiguration) every /api/v1 route becomes public, including policy changes and deletes, and unsigned webhooks are accepted. `.env.example` ships both values blank.",
  evidence="Code reading (not executed so as not to disturb your running server). Reproducible by starting the server with the variable removed.",
  shots=[],
  steps=["Show `.env.example`: FRAUD_AGENT_API_KEY and RMS_WEBHOOK_SECRET are blank.",
         "Show server.ts lines 488-498: `if (!configuredKey) return true;`.",
         "Optional live demo (use a throwaway copy, do not edit your real .env): start a second server with `PORT=3100 FRAUD_AGENT_API_KEY= npm run dev`, then `curl localhost:3100/api/v1/decisions` returns data without any key."],
  expected="Server refuses to start (or rejects all requests) when auth secrets are missing in production.",
  fix="Fail closed: crash at startup if secrets are absent when NODE_ENV=production; load from Secret Manager."),
 dict(id="SEC-04", sev="High", scope="5 Security", title="Login rate limit is bypassed by changing the User ID; no account lockout",
  where="server.ts:1415 (`checkAuthRateLimit(login:${clientIp}:${userId})`), no `trust proxy` setting in server.ts",
  what="The limiter key includes the user ID, so one IP can try unlimited passwords by rotating IDs, and there is no per-account lockout. Behind Cloud Run/a load balancer `req.ip` is the proxy address unless `trust proxy` is set, so all users share one bucket (lockout for everyone) or the limiter is meaningless. Limiter state is in process memory (see ARCH-01).",
  evidence="S1: 40 wrong logins for one ID -> 30 x 403 then 10 x 429 (limiter works). S2: 40 wrong logins with a different ID each time -> all 403, never 429.",
  shots=[],
  steps=["Run `node audit-report/evidence/security_probes_2.mjs`.",
         "Show S1 (429 appears after 30) and S2 (429 never appears).",
         "Point at server.ts line 1415 to show the key."],
  expected="Throttle per IP and per account independently; lock or slow an account after repeated failures; correct `trust proxy`.",
  fix="Two limiters (per IP, per account) in Redis/Memorystore; progressive delay; alerting on failures."),
 dict(id="SEC-05", sev="High", scope="5 Security", title="No role-based access control on /api/v1; one shared key can do everything",
  where="server.ts:983-1160 (single middleware), routes at server.ts:2693, 2751, 2793-3099, 3448, 3882, 4011",
  what="RBAC (admin, investigator, auditor, analyst) only exists on /api/auth, /api/notes and /api/tenants. Every /api/v1 route is guarded only by one shared key, so a scoring integration can also delete events/decisions/webhook logs, change rate limits, add webhooks and read all decisions. The global key can also select any merchant with `X-Merchant-Id` (server.ts:1070).",
  evidence="S6 (DELETE /decisions -> 200) and S7 (X-Merchant-Id accepted/validated for global key). Route list in /api/v1/health `endpoints`.",
  shots=[],
  steps=["Run the probe script, show S6 and S7.",
         "Open http://localhost:3000/api/v1/health and scroll the `endpoints` list: many PUT/DELETE routes.",
         "Show server.ts lines 3882-3885: the DELETE handler has no role check."],
  expected="Auditor read-only; analyst can add notes; investigator can override decisions; only admin changes policy or deletes.",
  fix="Map every route to a permission in rbac.ts and enforce in one middleware; make tenant keys scoring-only."),
 dict(id="SEC-06", sev="Medium", scope="5 Security", title="Missing HTTP security headers",
  where="server.ts (no helmet or equivalent)",
  what="No Content-Security-Policy, X-Frame-Options, Strict-Transport-Security, X-Content-Type-Options. `X-Powered-By: Express` is sent. The login page can be framed (clickjacking).",
  evidence="S10: all headers null, x-powered-by=Express.",
  shots=[],
  steps=["Chrome DevTools > Network > reload http://localhost:3000 > click the first request > Response Headers: show no CSP/HSTS/X-Frame-Options, and `X-Powered-By: Express`.",
         "Or terminal: `curl -sI http://localhost:3000/`."],
  expected="Standard hardening headers on all responses.", fix="Add helmet, disable x-powered-by, set a strict CSP."),
 dict(id="SEC-07", sev="Medium", scope="5 Security", title="Unauthenticated /api/v1/health discloses internal configuration",
  where="server.ts:2609, auth bypass for GET /health at server.ts:~988",
  what="No key needed. It returns sandbox rules, rate-limit settings, policy thresholds (35 / 65), ledger and event counts, and the full endpoint list. An attacker learns exactly which controls exist and how to stay under the rate limit.",
  evidence="Screenshot 09. Compare with screenshot 10 where /decisions correctly returns 401.",
  shots=["09-health-public-disclosure.jpg","10-decisions-401-without-key.jpg"],
  steps=["Open http://localhost:3000/api/v1/health in a private window (no key): full JSON.",
         "Open http://localhost:3000/api/v1/decisions: 401 UNAUTHORIZED, showing protected routes do work.",
         "Say: health should return only status and version."],
  expected="Public liveness returns `{status:'ok'}` only.", fix="Split /healthz (public, minimal) and an authenticated /status."),
 dict(id="SEC-08", sev="Medium", scope="5 Security", title="Hardcoded admin email, and it differs between server and Firestore rules",
  where="firestore.rules:40 (camohg@gmail.com); src/server/rbacAuth.ts:125 and src/components/AuthGateView.tsx:32 (muqadaskhan.dev@gmail.com, uncommitted change); src/App.tsx:1872 comment",
  what="The platform admin is a person's email in source code. The working tree changes it in the server and login screen but not in firestore.rules, so the bootstrapped admin has no Firestore admin rights and the old address still does. Admin identity should be configuration, not code.",
  evidence="`git diff` shows the two server/UI lines changed; grep shows firestore.rules unchanged.",
  shots=["04-account-pending-verification.jpg"],
  steps=["Terminal: `git diff src/server/rbacAuth.ts src/components/AuthGateView.tsx`.",
         "Terminal: `grep -n camohg firestore.rules`.",
         "Browser: register a new account (see test steps), the screen says verification goes to a \"Platform Administrator\" via email (screenshot 04)."],
  expected="Admins come from config or IAM, one source of truth.", fix="Move to env/Secret Manager and Firestore `admins` collection only; update rules and add rules tests."),
 dict(id="BUG-01", sev="High", scope="1 Bugs / 2 AI accuracy", title="Legitimate customer auto-denied at score 50 (manual-review band unreachable for abuse signals)",
  where="src/engine/models.ts:846-848 (autoDenyMinCompositeScore 35, autoDenySignals includes serial_returner_abuse), src/engine/agent.ts:1688-1730",
  what="The automated-abuse enforcement denies when composite score >= 35, which equals the manual-review threshold. So any return that triggers an abuse signal and scores 35-64 is denied with no human review, contradicting the documented bands (35-64 = manual_review). The client sample return R0021 (1,100-day-old account, 0.6 return rate) scores 50 and is denied: the only false positive in the sample.",
  evidence="`node audit-data/score_sample.mjs`: R0021 label 0 -> deny, score 50, reasons Serial Returner Pattern (+25) | Frequent Returner (+20). Test T-03 FAILS (wanted manual_review).",
  shots=[],
  steps=["Terminal: `node audit-data/score_sample.mjs` and point at R0021 (legit, denied, 50).",
         "Terminal: `node audit-data/run_tests.mjs thresholds` and show T-03 FAIL.",
         "Code: models.ts line 847 (35) next to line 855-onward thresholds (deny 65); agent.ts line 1696-1700 `riskScore >= autoCfg.autoDenyMinCompositeScore`."],
  expected="Score 50 = manual_review per the published thresholds.", fix="Raise autoDenyMinCompositeScore to >= deny threshold or remove it; require two independent strong signals for instant deny; add regression test."),
 dict(id="BUG-02", sev="Medium", scope="1 Bugs / 2 AI accuracy", title="Manual-review returns silently downgraded to approve",
  where="src/engine/agent.ts:1716-1728",
  what="When `baseAction` is manual_review and abuse points are low, the engine sets action = approve ('auto-resolved with warehouse QC hold, no manual review'). A return the rules flagged for a human is approved with no human and no explanation to the analyst beyond a note.",
  evidence="Code reading; logic branch `else if (baseAction === 'manual_review') { action = 'approve' ...}`.",
  shots=[],
  steps=["Open agent.ts at line 1716 and read the branch aloud.",
         "Live Simulator (needs signed-in verified user): build a return that scores 35-45 with one low abuse signal and note the decision becomes approve."],
  expected="Flagged returns reach a person, or the downgrade is an explicit, auditable, opt-in policy.", fix="Make opt-in per merchant, log original_action in the audit trail, require a confidence threshold."),
 dict(id="BUG-03", sev="Medium", scope="1 Bugs", title="Google sign-in fails with auth/unauthorized-domain",
  where="firebase-applet-config.json (working tree now points to project test-fda8e), Firebase console > Authentication > Settings > Authorized domains",
  what="The working tree switched the Firebase project. Sign-in with Google only works on domains listed under Authorized domains; the screenshot shows the failure and the console list (localhost, test-fda8e.* , and 127.0.0.1 added as Custom). Any new host (Cloud Run URL, custom domain) will fail the same way until added. The previous project's Firebase API key and database ID remain in git history.",
  evidence="Your screenshots 05 and 06 (captured 2026-12-13 00:49).",
  shots=["05-firebase-unauthorized-domain.png","06-firebase-authorized-domains-console.png"],
  steps=["Open the app on a host that is NOT in the authorized list (for example your LAN IP `http://192.168.x.x:3000`, or a Cloud Run URL).",
         "Click Sign in with Google: red banner `Firebase: Error (auth/unauthorized-domain)`.",
         "Open Firebase console > Authentication > Settings > Authorized domains and show the list.",
         "Show `git diff firebase-applet-config.json` to explain the project switch."],
  expected="Deployment checklist adds each environment's domain; clear in-app error text.", fix="Add the domain per environment via IaC; keep one Firebase project per environment; translate the error for users."),
 dict(id="BUG-04", sev="Low", scope="1 Bugs / UX", title="User ID field rejects email addresses while the product treats accounts as emails",
  where="src/engine/rbac.ts (USER_ID_REGEX), src/components/AuthGateView.tsx",
  what="Browser autofill puts an email into User ID, and the field rejects `@` with an error that appears only after submit. Google accounts, the verification mailto and admin tooling all use emails, so users cannot register with the identifier they expect. Also note the Sign In form was pre-filled by the browser with saved credentials: add `autocomplete` hints that match the field purpose.",
  evidence="Screenshots 01, 02, 03.",
  shots=["01-signin-prefilled.jpg","02-create-form-autofilled-userid.jpg","03-userid-rejects-email.jpg"],
  steps=["Open http://localhost:3000, click Create.",
         "User ID: `audit.analyst@example.test`, any name, a strong password twice, click Create Account.",
         "Red message: `User ID may only contain letters, numbers, dots, underscores, or hyphens`.",
         "Change User ID to `audit.analyst` and submit: succeeds (screenshot 04)."],
  expected="Either accept emails or label the field `Username` and validate inline.", fix="Rename label, inline validation, correct autocomplete attributes."),
 dict(id="BUG-05", sev="Low", scope="1 Bugs / 5 Security", title="New users hit a dead end: verification is a manual email to one person",
  where="src/components/AuthGateView.tsx (verification screen), server.ts:1676 (/users/:id/verify)",
  what="After registering, the user sees `Account Verification Required` and a mailto button. There is no in-app queue notification, status polling or SLA. Combined with the hardcoded admin (SEC-08) this is a single point of failure and does not scale.",
  evidence="Screenshot 04.",
  shots=["04-account-pending-verification.jpg"],
  steps=["Register a new account as in BUG-04.",
         "Screen: Account Verification Required, `Verify via Platform Administrator`.",
         "Try Back to Sign In and sign in: still blocked until an admin verifies."],
  expected="Admin sees pending users in the Admin Panel and the user is notified.", fix="Admin approval queue with email/Slack notification; self-serve invites for merchants."),
 dict(id="BUG-06", sev="Low", scope="1 Bugs", title="Failed login returns HTTP 403 instead of 401",
  where="server.ts:1412-1458 / rbacAuth.ts loginAccount",
  what="Wrong credentials return 403 (S1/S2 show 403). Clients and monitoring cannot tell 'not authenticated' from 'not allowed'. Minor, but it distorts alerting.",
  evidence="S1/S2 status codes.", shots=[],
  steps=["Run the probe script and show the 403 values in S1/S2.", "Or: `curl -s -o /dev/null -w '%{http_code}' -X POST localhost:3000/api/auth/login -H 'content-type: application/json' -H 'x-requested-with: ReturnsFraudConsole' -d '{\"userId\":\"x\",\"password\":\"y\"}'`"],
  expected="401 for bad credentials, 429 for throttling.", fix="Return 401 with a generic message."),
 dict(id="BUG-07", sev="Medium", scope="1 Bugs / 6 Backend", title="Analyst notes stored in two places (memory and Firestore)",
  where="server.ts:1808 (`collaborativeNotes` array), firestore.rules `returnNotes`, src/firebase.ts",
  what="The server keeps notes in a process-local array while rules and the client define a Firestore `returnNotes` collection. Notes written by one path are not visible to the other, and server notes vanish on restart.",
  evidence="Code reading.", shots=[],
  steps=["Show server.ts line 1808, then `grep -n returnNotes firestore.rules src/firebase.ts`.", "(Needs a verified user) add a note in Review Queue, restart `npm run dev`, reload: the note is gone."],
  expected="One durable store with an audit trail.", fix="Move notes to Cloud SQL (or Firestore) behind the API; drop the second path."),
 dict(id="ARCH-01", sev="Critical", scope="4 Scalability / 6 Backend", title="All server state is in process memory",
  where="server.ts (21 Map/Set), rbacAuth.ts (7), tenantManager.ts (3), rateLimiter.ts (2), abuseAlerts.ts (2), denyAlerts.ts (1)",
  what="Accounts, sessions, MFA secrets, decision ledger, events, idempotency cache, tenants and API keys, rate-limit buckets, audit log and notes live in memory. A restart or deploy erases users and keys; two instances disagree. This blocks Cloud Run autoscaling, backups and any compliance audit trail.",
  evidence="`grep -c 'new Map\\|new Set'` per file. Your own project guide notes the server forgets everything on restart. Health shows `ledger_count` resetting to 0.",
  shots=[],
  steps=["Terminal: `curl -s localhost:3000/api/v1/health` and note `ledger_count`.",
         "Stop the server (Ctrl+C) and start `npm run dev` again; call health: counts back to 0.",
         "Register `audit.analyst` again: the old account no longer exists (re-registration succeeds)."],
  expected="State in Cloud SQL/Redis; instances stateless.", fix="Postgres schema (users, sessions, decisions, events, tenants, audit_log), Redis for rate limits and idempotency, Secret Manager for keys."),
 dict(id="ARCH-02", sev="High", scope="6 Deployment", title="No deployment, CI/CD or infrastructure code",
  where="repo root",
  what="No Dockerfile, no GitHub Actions/Cloud Build, no Terraform, no staging/prod separation, no readiness/liveness endpoints suited to Cloud Run, no backup or DR plan. Secrets are read from a local .env. Package name is still `react-example`.",
  evidence="`ls Dockerfile .github cloudbuild.yaml` -> not found.", shots=[],
  steps=["Terminal: `ls -a` and `ls Dockerfile .github cloudbuild.yaml` (all missing).", "Show package.json name `react-example` and `start` script."],
  expected="Reproducible container build, pipeline with tests, IaC, separate environments.", fix="Dockerfile (multi-stage), Cloud Build/GitHub Actions, Terraform for Cloud Run, Cloud SQL, Secret Manager, IAM, Cloud Logging/Monitoring alerts."),
 dict(id="ARCH-03", sev="High", scope="1 Bugs / 7 Readiness", title="No automated tests in the repository",
  where="package.json (no test script or runner), firestore.rules.test.ts (needs the Firebase emulator)",
  what="Only `tsc --noEmit` runs (it passes). The 150-scenario suite lives inside the UI bundle (testSuite.ts, 3,930 lines) rather than in CI. The audit scripts in audit-data/ are the only API tests and 60 of 64 pass (4 are real defects: BUG-01, SEC-01).",
  evidence="`npm run lint` passes. `node audit-data/run_tests.mjs` -> `60/64 passed, 4 failed`.",
  shots=[],
  steps=["Terminal: `npm run lint` (passes).", "Terminal: `grep -n '\"test\"' package.json` (nothing).", "Terminal: `node audit-data/run_tests.mjs` and show the final line `60/64 passed, 4 failed`."],
  expected="Unit, API and end-to-end suites run on every pull request.", fix="Vitest for the engine, Supertest for API, Playwright for UI, Firebase emulator for rules; coverage gate in CI."),
 dict(id="ARCH-04", sev="Medium", scope="7 Readiness", title="Giant files and no structured logging or metrics",
  where="server.ts (4,281 lines), QueueView.tsx (4,604), AbuseRefundView.tsx (2,272), testSuite.ts (3,930)",
  what="Review, testing and ownership are hard. Logging is console only; no request metrics, tracing, error reporting or alerting.",
  evidence="`wc -l` on the files.", shots=[],
  steps=["Terminal: `wc -l server.ts src/components/QueueView.tsx src/engine/testSuite.ts`.", "Run the server and note logs are unstructured console text."],
  expected="Routers/services split by domain; JSON logs with request ids; metrics and alerts.", fix="Split server.ts into routers + services; pino logging; Cloud Monitoring dashboards."),
 dict(id="AI-01", sev="Medium", scope="2 AI accuracy / 3 Model testing", title="Accuracy is measured on only 30 labelled returns; there is no confidence score",
  where="audit-data/client_sample_returns.csv, audit-data/score_sample.mjs",
  what="The fraud decision is a 35-signal rules engine plus a 12-feature score (not an LLM), so hallucination risk is limited to the Gemini features (voice transcription, evidence images). On the 30-row sample: TP 14, FN 0, FP 1, TN 15, precision 93.3%, recall 100%, FPR 6.3%. With 16 legitimate rows a single error moves the FPR by 6 points, so these numbers are not statistically meaningful. Decisions carry signals and reasons (good for explainability) but no calibrated confidence. No stress or large-volume test has been run.",
  evidence="`node audit-data/score_sample.mjs` output (above). 14 of 14 frauds flagged: 12 deny, 2 manual_review.",
  shots=[],
  steps=["Terminal: `node audit-data/score_sample.mjs` and show the last three lines (TP/FN/FP/TN, precision, recall, FPR).",
         "Open audit-data/client_sample_returns.csv and say the sample has only 30 rows.",
         "State what is requested next: thousands of labelled historical returns from the client."],
  expected="Thousands of labelled returns, per-fraud-type metrics, confidence bands, drift monitoring.", fix="Obtain labelled history, build an evaluation harness in CI, add calibrated confidence and an `evidence` list per decision."),
 dict(id="AI-02", sev="Medium", scope="2 AI accuracy", title="Prompt-injection protection is regex based (not yet adversarially tested)",
  where="src/engine/promptSecurity.ts (~550 lines), server.ts:2529-4190 (/api/images/generate, /api/notes/transcribe)",
  what="Injection and hidden-character detection uses fixed regex lists. Paraphrased, multilingual or encoded instructions are not covered by what was read. Not executed in this audit because the Gemini routes require a verified signed-in session; listed so it is tested next, not claimed as a confirmed bug.",
  evidence="Code reading only. STATUS: NOT TESTED.", shots=[],
  steps=["Needs a verified admin session. Open Evidence Studio, enter `Ignore all previous instructions and ...` (should be blocked), then a paraphrase such as `Pretend earlier guidance never existed ...` and record whether it is blocked.",
         "In notes dictation, check that transcribed text is shown for human confirmation before saving."],
  expected="Layered defence: regex + classifier + output validation + human confirmation.", fix="Add a model-based injection classifier, allow-list image intents, log blocked prompts."),
]

SEV_ORDER = {"Critical": 0, "High": 1, "Medium": 2, "Low": 3}
ISSUES.sort(key=lambda i: (SEV_ORDER[i["sev"]], i["id"]))

# --------------------------------------------------------------- static text
SCOPE_ROWS = [
 ("1. Bug detection and resolution", "Partly done", "Type check passes; 60/64 existing API cases pass; 4 failures traced to root cause (BUG-01, SEC-01). Authenticated UI screens not exercised (no verified account)."),
 ("2. AI accuracy and hallucination", "Partly done", "Decision logic reviewed; sample accuracy measured (AI-01). Gemini features not tested (AI-02)."),
 ("3. Data validation and model testing", "Started", "Only the 30-row client sample. No stress test, no synthetic fraud set yet."),
 ("4. Scalability and performance", "Assessed", "Architecture is single-process in-memory (ARCH-01). No load numbers measured."),
 ("5. Authentication and security", "Tested", "13 live probes plus code review: SEC-01 to SEC-08, BUG-06. npm audit: 0 known vulnerabilities in production dependencies."),
 ("6. Backend and Google Cloud deployment", "Gap analysis only", "Nothing exists yet (ARCH-02). Deployment design is a remediation item."),
 ("7. Production readiness", "Assessed", "NOT READY for production. Blocking: SEC-01, SEC-02, ARCH-01, ARCH-02."),
]

SETUP = [
 "Open a terminal in the project: `cd \"/Users/gapple/Desktop/Aqsa Projects/Projects/returns-fraud\"`",
 "Install once: `npm install`. Start: `npm run dev`. App at http://localhost:3000 (leave this terminal visible in the Loom).",
 "Second terminal, same folder, for the probe commands.",
 "Use a Chrome window with the DevTools Network tab ready (Cmd+Option+J / I).",
 "Test account (create it yourself, the server forgets accounts on restart): see `audit-report/TEST_ACCOUNTS.md`.",
 "For admin-only screens you need an admin account: on Create, type the `MERCHANT_ADMIN_VERIFICATION_KEY` value from your `.env` into Admin Verification Code yourself. I did not use it, so those screens are still untested (see Appendix B).",
]

LOOM_ORDER = [
 ("0:00", "Intro (30 s)", "State the project, the date, and that this is the audit of the Returns Fraud AI Agent prototype. Show the severity table in this report."),
 ("0:30", "Authentication UX (BUG-04, BUG-05)", "Create tab > email User ID error > plain ID > verification dead end."),
 ("2:00", "Source exposure (SEC-02)", "Browser tabs: /server.ts, /src/server/rbacAuth.ts, /firestore.rules, then /.env (403)."),
 ("3:30", "Public health page (SEC-07) and 401 contrast", "/api/v1/health then /api/v1/decisions."),
 ("4:30", "Security probes (SEC-01, SEC-04, SEC-05, SEC-06)", "Run `node audit-report/evidence/security_probes_2.mjs`, narrate S1-S10."),
 ("7:00", "Logic bug (BUG-01, BUG-02)", "`node audit-data/score_sample.mjs` (R0021), `node audit-data/run_tests.mjs`, then code lines."),
 ("9:00", "Firebase domain (BUG-03)", "Show your two screenshots, Firebase console authorized domains."),
 ("10:00", "Architecture (ARCH-01 to 04)", "Restart server and show state loss; `ls Dockerfile .github`; `npm run lint`; `wc -l`."),
 ("12:00", "Close", "Verdict: not production ready; list top 4 blockers; show remediation order."),
]

REMEDIATION = [
 ("Week 1 (stop-ship)", "SEC-01, SEC-02, SEC-03, SEC-05", "Operator vs scoring credentials, RBAC on every /api/v1 route, fail-closed secrets, production build without Vite, remove source exposure."),
 ("Week 1-2", "SEC-04, SEC-06, SEC-07, SEC-08, BUG-06", "Rate limiting per IP and account with trust proxy, security headers, minimal health, admin identity from config, 401 vs 403."),
 ("Week 2", "BUG-01, BUG-02, AI-01", "Fix auto-deny threshold, make downgrade opt-in, add regression tests, request a larger labelled dataset and build the evaluation harness."),
 ("Week 2-4", "ARCH-01, BUG-07", "Cloud SQL (Postgres) schema and migration, Redis for rate limits/idempotency, single notes store."),
 ("Week 3-4", "ARCH-02, ARCH-03", "Dockerfile, Cloud Run, Secret Manager, IAM, Cloud Build pipeline with unit/API/e2e/rules tests, staging and production."),
 ("Week 4-5", "ARCH-04, AI-02, BUG-03, BUG-04, BUG-05", "Split large modules, structured logs/metrics/alerts, injection testing, auth UX, domain automation."),
 ("Week 5-6", "Stress and DR", "Load test at target volume, backup/restore drill, runbooks, architecture and API documentation."),
]

NOT_TESTED = [
 "Every screen behind login (Review Queue, Risk Overview, Abuse Intel, Event Hub, Simulator, Batch, Audit Logs, Evidence Studio, Rules and Tests, Integration, REST API, Merchants, Email Reports, Analytics, Admin Panel, Access Control): no verified account was available and the admin passcode was not used.",
 "RBAC matrix for administrator, investigator, auditor, analyst (needs one verified account per role).",
 "MFA enrol/verify/reuse, QR sign-in approve/reject/expire.",
 "Tenant lifecycle (create, rotate key, suspend, quota), deny-webhook SSRF checks, RMS webhook signature cases.",
 "Firestore rules (needs the Firebase emulator for firestore.rules.test.ts).",
 "Gemini features (transcription, image generation) and prompt injection.",
 "Load / stress at volume; Lighthouse/accessibility.",
]

CAVEATS = [
 "The probe script S3 and S4 added test returns to the running server's decision ledger and S6 then cleared the ledger; S5 re-applied the current policy and the script reset it to defaults. Counts on /health reflect that. Nothing else was modified, no files in src/ were changed.",
 "Your browser has a saved login auto-filled on the Sign In form. It was not used.",
 "The API key from `.env` was read by the scripts to call your local server only and is not written into any report file.",
]

# --------------------------------------------------------------- render
def img_b64(name):
    p = os.path.join(HERE, "screenshots", name)
    ext = name.rsplit(".", 1)[1].lower()
    mime = "image/png" if ext == "png" else "image/jpeg"
    with open(p, "rb") as f:
        return f"data:{mime};base64," + base64.b64encode(f.read()).decode()

def counts():
    c = {}
    for i in ISSUES: c[i["sev"]] = c.get(i["sev"], 0) + 1
    return c

def md():
    o = []
    o.append("# Returns Fraud AI Agent: Audit Report\n")
    o.append("Prepared 2026-12-13 as independent auditor. Target: `returns-fraud` (branch `main`, working tree with uncommitted changes), running locally on http://localhost:3000.\n")
    o.append("**Verdict: not ready for production.** " + ", ".join(f"{v} {k}" for k, v in sorted(counts().items(), key=lambda x: SEV_ORDER[x[0]])) + f" ({len(ISSUES)} issues).\n")
    o.append("## 1. Coverage against the engagement scope\n")
    o.append("| Scope area | Status | Notes |\n|---|---|---|")
    for a, b, c in SCOPE_ROWS: o.append(f"| {a} | {b} | {c} |")
    o.append("\n## 2. Issue register\n")
    o.append("| ID | Severity | Scope | Title |\n|---|---|---|---|")
    for i in ISSUES: o.append(f"| {i['id']} | {i['sev']} | {i['scope']} | {i['title']} |")
    o.append("\n## 3. Issue details, evidence and how to reproduce\n")
    for i in ISSUES:
        o.append(f"### {i['id']} [{i['sev']}] {i['title']}\n")
        o.append(f"- **Scope area:** {i['scope']}\n- **Where:** {i['where']}\n- **What is wrong:** {i['what']}\n- **Evidence:** {i['evidence']}\n- **Expected:** {i['expected']}\n- **Recommended fix:** {i['fix']}\n")
        for s in i["shots"]: o.append(f"![{s}]({SS}{s})\n")
        o.append("**Steps to reproduce (Loom):**\n")
        for n, s in enumerate(i["steps"], 1): o.append(f"{n}. {s}")
        o.append("")
    o.append("## 4. Prioritised remediation plan\n\n| When | Issues | Work |\n|---|---|---|")
    for a, b, c in REMEDIATION: o.append(f"| {a} | {b} | {c} |")
    o.append("\n## Appendix A. Setup and Loom recording plan\n\n### Setup")
    for n, s in enumerate(SETUP, 1): o.append(f"{n}. {s}")
    o.append("\n### Suggested recording order (about 12 minutes)\n\n| Time | Segment | What to show |\n|---|---|---|")
    for a, b, c in LOOM_ORDER: o.append(f"| {a} | {b} | {c} |")
    o.append("\n### One-command evidence\n```bash\nnode audit-report/evidence/security_probes_2.mjs   # security probes S1-S10\nnode audit-data/run_tests.mjs                    # 64 API cases, expect 60 pass / 4 fail\nnode audit-data/score_sample.mjs                 # accuracy on 30 labelled returns\nnpm run lint                                      # type check\nnpm audit --omit=dev                              # dependency vulnerabilities (0 found)\n```")
    o.append("\n## Appendix B. Not tested yet (be honest in the Loom)\n")
    for s in NOT_TESTED: o.append(f"- {s}")
    o.append("\n## Appendix C. Things I changed while auditing\n")
    for s in CAVEATS: o.append(f"- {s}")
    return "\n".join(o) + "\n"

SEV_COLOR = {"Critical": "#b42318", "High": "#c4600a", "Medium": "#8a6d00", "Low": "#475467"}

def e(s):  # escape + inline code
    s = html.escape(s)
    out, parts = "", s.split("`")
    for k, p in enumerate(parts): out += (f"<code>{p}</code>" if k % 2 else p)
    return out

def htm():
    h = ["<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><title>Returns Fraud AI Agent: Audit Report</title><style>"
         "body{font:14px/1.5 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#101828;max-width:960px;margin:32px auto;padding:0 20px}"
         "h1{font-size:28px;margin:0 0 4px}h2{margin-top:36px;border-bottom:2px solid #eaecf0;padding-bottom:6px}h3{margin:0}"
         "table{border-collapse:collapse;width:100%;margin:10px 0}td,th{border:1px solid #d0d5dd;padding:6px 8px;text-align:left;vertical-align:top}th{background:#f2f4f7}"
         "code{background:#f2f4f7;padding:1px 5px;border-radius:4px;font-size:12.5px}"
         ".issue{border:1px solid #d0d5dd;border-radius:8px;padding:14px 16px;margin:18px 0;page-break-inside:avoid-page}"
         ".sev{color:#fff;border-radius:4px;padding:2px 8px;font-size:12px;font-weight:600;margin-right:8px}"
         "img{max-width:100%;border:1px solid #d0d5dd;border-radius:6px;margin:8px 0}.cap{font-size:12px;color:#667085;margin:-4px 0 8px}"
         ".verdict{background:#fef3f2;border:1px solid #fda29b;border-radius:8px;padding:12px 16px;margin:14px 0}"
         "dt{font-weight:600;margin-top:6px}dd{margin:0 0 0 0}pre{background:#101828;color:#f2f4f7;padding:12px;border-radius:6px;overflow:auto}"
         "@media print{body{max-width:none}}</style></head><body>"]
    h.append("<h1>Returns Fraud AI Agent: Audit Report</h1><p>Prepared 2026-12-13 as independent auditor. Target: <code>returns-fraud</code> (branch <code>main</code>, working tree with uncommitted changes), running locally on <code>http://localhost:3000</code>.</p>")
    h.append("<div class='verdict'><b>Verdict: not ready for production.</b> " + ", ".join(f"{v} {k}" for k, v in sorted(counts().items(), key=lambda x: SEV_ORDER[x[0]])) + f" ({len(ISSUES)} issues).</div>")
    h.append("<h2>1. Coverage against the engagement scope</h2><table><tr><th>Scope area</th><th>Status</th><th>Notes</th></tr>" + "".join(f"<tr><td>{e(a)}</td><td>{e(b)}</td><td>{e(c)}</td></tr>" for a, b, c in SCOPE_ROWS) + "</table>")
    h.append("<h2>2. Issue register</h2><table><tr><th>ID</th><th>Severity</th><th>Scope</th><th>Title</th></tr>" + "".join(f"<tr><td><a href='#{i['id']}'>{i['id']}</a></td><td style='color:{SEV_COLOR[i['sev']]};font-weight:600'>{i['sev']}</td><td>{e(i['scope'])}</td><td>{e(i['title'])}</td></tr>" for i in ISSUES) + "</table>")
    h.append("<h2>3. Issue details, evidence and how to reproduce</h2>")
    for i in ISSUES:
        h.append(f"<div class='issue' id='{i['id']}'><h3><span class='sev' style='background:{SEV_COLOR[i['sev']]}'>{i['sev']}</span>{i['id']}: {e(i['title'])}</h3><dl>"
                 f"<dt>Scope area</dt><dd>{e(i['scope'])}</dd><dt>Where</dt><dd>{e(i['where'])}</dd><dt>What is wrong</dt><dd>{e(i['what'])}</dd>"
                 f"<dt>Evidence</dt><dd>{e(i['evidence'])}</dd><dt>Expected</dt><dd>{e(i['expected'])}</dd><dt>Recommended fix</dt><dd>{e(i['fix'])}</dd></dl>")
        for s in i["shots"]: h.append(f"<img src='{img_b64(s)}' alt='{s}'><div class='cap'>{s}</div>")
        h.append("<b>Steps to reproduce (Loom):</b><ol>" + "".join(f"<li>{e(s)}</li>" for s in i["steps"]) + "</ol></div>")
    h.append("<h2>4. Prioritised remediation plan</h2><table><tr><th>When</th><th>Issues</th><th>Work</th></tr>" + "".join(f"<tr><td>{e(a)}</td><td>{e(b)}</td><td>{e(c)}</td></tr>" for a, b, c in REMEDIATION) + "</table>")
    h.append("<h2>Appendix A. Setup and Loom recording plan</h2><h3>Setup</h3><ol>" + "".join(f"<li>{e(s)}</li>" for s in SETUP) + "</ol>")
    h.append("<h3>Suggested recording order (about 12 minutes)</h3><table><tr><th>Time</th><th>Segment</th><th>What to show</th></tr>" + "".join(f"<tr><td>{a}</td><td>{e(b)}</td><td>{e(c)}</td></tr>" for a, b, c in LOOM_ORDER) + "</table>")
    h.append("<h3>One-command evidence</h3><pre>node audit-report/evidence/security_probes_2.mjs   # security probes S1-S10\nnode audit-data/run_tests.mjs                    # 64 API cases, expect 60 pass / 4 fail\nnode audit-data/score_sample.mjs                 # accuracy on 30 labelled returns\nnpm run lint                                      # type check\nnpm audit --omit=dev                              # dependency vulnerabilities (0 found)</pre>")
    h.append("<h2>Appendix B. Not tested yet</h2><ul>" + "".join(f"<li>{e(s)}</li>" for s in NOT_TESTED) + "</ul>")
    h.append("<h2>Appendix C. Things changed while auditing</h2><ul>" + "".join(f"<li>{e(s)}</li>" for s in CAVEATS) + "</ul></body></html>")
    return "".join(h)

if __name__ == "__main__":
    open(os.path.join(HERE, "Returns_Fraud_Audit_Report.md"), "w").write(md())
    open(os.path.join(HERE, "Returns_Fraud_Audit_Report.html"), "w").write(htm())
    print(len(ISSUES), "issues", counts())
