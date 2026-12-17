# Returns Fraud Agent: project guide and audit test plan

Written for: the auditor taking over this codebase with no prior knowledge of it.
Prepared 2026-12-11 from reading the code. Where a description comes only from file names and exports (not a full read of the file), it says "confirm in audit".

---

## 1. What this project is, in plain English

When a customer returns an item to a shop, some returns are fraud: wearing and returning clothes ("wardrobing"), returning an empty box, swapping a cheap item for an expensive one, forging a receipt, cashing out gift cards, and so on.

This application is a **fraud scoring service plus a review console** for those returns:

1. A returns system (Shopify, Loop, Narvar, a store POS, and similar) sends a return to the service.
2. The service runs **35 fraud rules ("signals")** on it, each adding risk points, and produces a **risk score from 0 to 100**.
3. The score becomes a **decision**:
   - below 35: `approve`
   - 35 to 64: `manual_review` (a human looks at it)
   - 65 and above: `deny`
   - It also recommends how to release the refund: instantly, hold until warehouse quality check, or block and escalate.
4. Analysts see the decisions in a web console, review the flagged ones, add notes, override decisions, and get alerts.

The AI part: the **fraud score is rules-based plus a small 12-feature scoring model, not an LLM**. Google Gemini is only used for voice-to-text on analyst notes and for generating evidence images.

---

## 2. How it fits together

Everything runs as one Node process on port 3000 (`server.ts`): the Express server serves the API under `/api/...` and the React frontend. Firebase is used separately for sign-in and a few database collections.

```mermaid
%% flow: 01-architecture
flowchart TD
  U["Analyst browser: React console"]
  R["Returns systems: Shopify, Loop, Narvar, POS"]
  S["Express server.ts on port 3000"]
  F[("Firebase: Auth and Firestore")]
  E["Fraud engine: 35 signals"]
  M[("Server memory: sessions, decisions, events, notes, tenants")]
  G["Google Gemini"]
  W["Customer webhooks over HTTPS"]
  U -->|"login, notes, tenants"| S
  U -->|"sign-in, profiles, audit"| F
  R -->|"score, events, webhooks"| S
  S --> E
  S --> M
  S -->|"voice, images"| G
  S -->|"deny and abuse alerts"| W
```

Two things to keep in mind throughout the audit:
- The Express server does **not** use Firestore. Its sessions, decision ledger, events, notes and tenants live in memory (28 `Map` and `Set` structures) and are lost on restart.
- Firestore is written to by the browser directly, and [firestore.rules](../firestore.rules) is the only protection for it.

**Code size:** 73 TypeScript files, about 67,000 lines. Biggest: `server.ts` (4,281 lines), `testSuite.ts` (3,930), `QueueView.tsx` (4,604), `RulesAndTestsView.tsx` (2,780), `EvaluatorView.tsx` (2,637).

---

## 3. All modules and what each does

### 3.1 Frontend screens (src/components, 30 files)

The side menu is grouped as Operations, Workspace, Administration. What each user sees depends on their role.

**Operations**
- **Review Queue** (`QueueView.tsx`)
  - The analyst's main work list of scored returns.
  - Filter, sort, search, tag, flag, export to CSV, auto-refresh.
  - Override a decision (approve or deny) with a note.
  - Customer profile panel, risk heatmap, velocity alerts (same device or email returning 4 or more times in 24 hours).
  - Simulate incoming returns for demos.
- **Risk Overview** (`RiskOverviewView.tsx`, `RiskRuler.tsx`)
  - Summary of risk across all queued returns, with a PDF export.
- **Abuse and Refund Intel** (`AbuseRefundView.tsx`, `GhostReturnMonitor.tsx`)
  - Shows return-abuse and refund-fraud alerts, gift card and money order alerts, automated mitigations, and abuse-team routing.
  - Ghost Return Monitor: finds refunds issued for items that never came back to the warehouse (confirm in audit).
- **Event Hub** (`EventHubView.tsx`)
  - Live stream of events arriving from connected systems (returns platforms, POS, gift card and money order systems), with per-system ingestion statistics.

**Workspace**
- **Live Simulator** (`EvaluatorView.tsx`)
  - A form to build a return by hand, score it instantly, see every signal that fired, and add it to the queue.
- **Batch** (`BatchView.tsx`)
  - Paste a JSON list of returns and get decisions back as a table.
- **Audit Logs** (`AuditLogsView.tsx`, `AuditFlagTrendChart.tsx`)
  - History of decisions and RBAC actions, CSV export, trend chart.
- **Evidence Studio** (`ImageStudioView.tsx`)
  - Generates or edits evidence images with Gemini, with prompt-injection protection.
- **Notes** (`AddNoteDialog.tsx`, `ResponseDraftDialog.tsx`)
  - Analyst notes with voice dictation and AI category suggestions, and drafted customer responses.

**Configuration and integration**
- **Rules and Tests** (`RulesAndTestsView.tsx`)
  - Edit scoring weights and thresholds, load policy templates, detect conflicting rules, and run the built-in test suite (about 150 scenarios).
- **Integration and REST API** (`IntegrationView.tsx`, `RestApiView.tsx`)
  - RMS connector presets and field mapping.
  - An API console to try endpoints, plus the OpenAPI spec.
- **Merchants** (`MerchantsScaleView.tsx`)
  - Create merchant tenants, issue API keys, set plan quotas, run burst load tests, see fleet metrics.
- **Email Reports** (`EmailReportsView.tsx`)
  - Build and schedule daily flag summary reports.
- **Analytics** (`AnalyticsDashboard.tsx`, `FraudHeatmap.tsx`, `CustomerRiskSparkline.tsx`)
  - Usage and risk charts.

**Administration and access**
- **Admin Panel** (`AdminPanelView.tsx`) and **Access Control** (`AccessControlView.tsx`)
  - Verify or reject new accounts, change roles, view the RBAC audit trail, merchant onboarding.
- **Auth screens** (`AuthGateView.tsx`, `MfaGateView.tsx`, `QrCodeDisplay.tsx`)
  - Register, sign in, Google sign-in, authenticator-app MFA, QR sign-in from another device.
- **Shared** (`ErrorBoundary`, `ShortcutHelpModal`, `SignalLearnMoreDrawer`, `TuduLogo`)

### 3.2 Fraud engine (src/engine, 31 files)

**Scoring core**
- `agent.ts` (2,198 lines): the `ReturnsFraudAgent`. Runs all signals and builds the decision.
- `models.ts`: all types, the signal catalogue, default weights and thresholds (review at 35, deny at 65, high value at $500).
- `mlFeatures.ts`: the 12-feature risk vector behind the `ml_feature_anomaly` signal.
- `promptSecurity.ts`: scans text for prompt-injection and hidden characters; also hardens the image-generation prompt.
- `ruleConflictDetector.ts`: finds rule settings that contradict each other and can auto-resolve them.
- `velocityAlerts.ts`: detects the same device or email returning repeatedly within 24 hours.
- `ghostReturns.ts`: compares processed returns with warehouse stock updates (confirm in audit).

**Signals (35)** in four groups:
1. Core (9): fraud history, suspicious reason, frequent returner, high value, new account, return velocity, condition, abuse category, serial swap risk.
2. Return abuse (5): wardrobing, bracketing, policy window gaming, serial returner, cross-account ring.
3. Retail and refund fraud (about 10): stolen goods, receipt fraud, item swap, empty box, refund method mismatch, fake tracking or weight anomaly, chargeback abuse, instant refund abuse, promo exploit, unfunded gift card drain.
4. POS and gift card insider fraud, money orders, and the ML anomaly signal (about 11).

**Integration and data**
- `rmsAdapter.ts`: converts other systems' return formats into the app's format (Shopify, Loop, Narvar, Returnly, custom).
- `eventHub.ts`: registry of connected source systems and normalisers for gift card and money order events.
- `liveFeed.ts`: builds simulated incoming events for the console.
- `tenants.ts`, `policyTemplates.ts`, `rbac.ts`, `signalGlossary.ts`: merchant plan tiers, built-in policy templates, roles and permissions, signal explanations.

**Queue, notes, reporting**
- Queue helpers: `queueAutoRefresh`, `queueCsv`, `queueHeatmap`, `queueTags`.
- Notes: `noteCategorySuggestions`, `fraudResponseTemplates`, `voiceDictation`.
- Reporting: `auditCsv`, `auditTrend`, `customerRiskTrend`, `emailReportGenerator`, `fraudHeatmap`, `riskOverview`, `riskOverviewPdf`.
- `testSuite.ts` (the 150-scenario suite), `sampleData.ts` (demo data), `keyboardShortcuts.ts`.

### 3.3 Server modules (src/server, 7 files)

- `rbacAuth.ts` (2,240 lines): accounts, password login, session tokens, TOTP MFA, QR sign-in, Google token verification, admin verification key, auth audit log.
- `tenantManager.ts`: merchant tenants, per-merchant API keys (`rfa_live_...`), quotas, burst load test.
- `rateLimiter.ts`: token-bucket rate limiting (default 120 requests a minute, burst 150).
- `sandboxRules.ts`: safety limits while testing (max batch 25, max single return $25,000, blocks production identifiers, blocks policy changes and external webhooks).
- `denyAlerts.ts`: webhooks fired when a return is denied, with protection against calls to internal addresses.
- `abuseAlerts.ts`: routes abuse alerts to customer-service and fraud teams; tracks status routed, acknowledged, resolved.
- `openapi.ts`: generates the OpenAPI document.

### 3.4 Backend API (server.ts, about 70 routes)

| Area | Routes | Purpose |
| --- | --- | --- |
| Auth and MFA | `/api/auth/*` (about 19) | Challenge, register, login, Google verify, MFA enrol, confirm and verify, QR sign-in, users, roles, audit |
| Merchants | `/api/onboarding/merchants`, `/api/tenants/*` | Onboarding, tenants, API keys, load test |
| Notes | `/api/notes`, `/api/notes/transcribe` | Analyst notes and voice transcription |
| Console | `/api/console/try`, `/api/console/events/stream` | Lets the UI call the public API as an admin |
| Scoring | `/api/v1/returns/score`, `/returns/batch` | Core scoring |
| Decisions | `/api/v1/decisions` | Ledger of past decisions |
| Events | `/api/v1/events`, `/events/batch`, `/events/stream` | Ingest from other systems; live stream |
| Webhooks in | `/api/v1/webhooks/rms`, `/webhooks/logs` | Signed RMS webhooks |
| Policy | `/api/v1/policy`, `/signals` | Read and change the rules |
| Alerts | `/api/v1/alerts/*` (11) | Deny webhooks, abuse routing |
| Controls | `/api/v1/sandbox-rules`, `/rate-limit` | Safety and rate settings |
| Misc | `/api/v1/health`, `/openapi.json`, `/systems`, `/api/images/generate` | Health, spec, source systems, images |

### 3.5 Firebase (separate from the server)

- **Authentication:** Google and email/password sign-in.
- **Firestore collections:** `users`, `users/{id}/private`, `admins`, `merchantOnboardings`, `rbacAudit`, `returnNotes`. Access is controlled by [firestore.rules](../firestore.rules).

---

## 4. How the main flows work

Each flow below is also saved as its own file in [flows/](flows/) so it can be loaded into Miro (see section 7).

### 4.1 Scoring one return (the heart of the system)

Part 1 shows the checks a request passes before it is scored. Part 2 shows the scoring itself.

```mermaid
%% flow: 02a-scoring-request-checks
flowchart TD
  A["Returns system sends POST /api/v1/returns/score"] --> B{"Valid API key?"}
  B -->|"No"| X1["401 Unauthorized"]
  B -->|"Yes"| C{"Within rate limit and tenant quota?"}
  C -->|"No"| X2["429 Too many requests"]
  C -->|"Yes"| D{"Sandbox rules pass? size, value, production IDs"}
  D -->|"No"| X3["Blocked and logged as sandbox violation"]
  D -->|"Yes"| E{"Canonical request or payload plus mapping?"}
  E -->|"Mapped RMS payload"| F["normalizeRmsPayload converts to standard format"]
  E -->|"Canonical"| G["Validate required fields"]
  F --> G
  G -->|"Invalid"| X4["400 Validation error"]
  G -->|"Valid"| H["Go to scoring, next diagram"]
```

```mermaid
%% flow: 02b-scoring-and-outcome
flowchart TD
  A["Validated return request"] --> B["Sanitise text, scan for prompt injection and hidden characters"]
  B --> C["ReturnsFraudAgent.process runs 35 signals"]
  C --> D["Add up points to a 0 to 100 risk score"]
  D --> E{"Score against thresholds"}
  E -->|"under 35"| F["approve"]
  E -->|"35 to 64"| G["manual_review"]
  E -->|"65 and over"| H["deny"]
  F --> I["Pick refund gate: release, hold for warehouse QC, or block"]
  G --> I
  H --> I
  I --> J["Automated mitigations and abuse alert routing"]
  J --> K["Record in decision ledger and emit event to Event Hub"]
  K --> L["Return decision JSON with signals, reasons, score"]
```

### 4.2 Signing in (accounts, MFA, QR, Google)

```mermaid
%% flow: 03-authentication
flowchart TD
  A["Open the app"] --> B{"Have an account?"}
  B -->|"No"| C["Register: user ID, password, role"]
  C --> C1["Server issues a challenge nonce"]
  C1 --> C2{"Admin passcode correct? for admin accounts"}
  C2 -->|"No"| X1["Rejected, stays pending verification"]
  C2 -->|"Yes"| D["Account created, session token issued"]
  B -->|"Yes, password"| E["POST /api/auth/login"]
  B -->|"Yes, Google"| G["Firebase Google popup"]
  G --> G1["POST /api/auth/verify-google checks the Firebase ID token"]
  G1 --> D
  B -->|"Yes, QR from another device"| Q["Create QR session and wait"]
  Q --> Q1["Signed-in device scans and approves or rejects"]
  Q1 --> D
  E --> H{"Login rate limit OK and password valid?"}
  H -->|"No"| X2["401 or 429"]
  H -->|"Yes"| D
  D --> M{"MFA set up?"}
  M -->|"No"| M1["Enrol: show QR secret, confirm first code"]
  M -->|"Yes"| M2["Enter 6-digit authenticator code"]
  M1 --> Z["MFA verified: full access by role"]
  M2 --> Z
```

### 4.3 Return arrives from a returns platform (webhook)

```mermaid
%% flow: 04-rms-webhook
flowchart TD
  A["Returns platform POSTs to /api/v1/webhooks/rms"] --> B{"X-Webhook-Signature valid? HMAC-SHA256"}
  B -->|"No"| X1["401 Invalid signature"]
  B -->|"Yes"| C{"Body is a JSON object?"}
  C -->|"No"| X2["400 Invalid body"]
  C -->|"Yes"| D["Normalise payload using the platform mapping"]
  D --> E["Sanitise and scan text"]
  E --> F["Score with the fraud agent"]
  F --> G["Save delivery in webhook log, newest first"]
  G --> H["Record decision in ledger"]
  H --> I["Emit event to Event Hub"]
  I --> J["Return decision and routing action to the platform"]
```

### 4.4 Events from POS, gift card and money order systems

```mermaid
%% flow: 05-event-ingestion
flowchart TD
  A["System sends POST /api/v1/events or /events/batch"] --> B["Authenticate key and rate limit"]
  B --> C["resolveSourceSystemId identifies the sending system"]
  C --> D{"Event type"}
  D -->|"Return"| E["Normalise to a return request"]
  D -->|"Gift card load"| F["normalizeGiftcardLoadPayload"]
  D -->|"Money order"| G["normalizeMoneyOrderEventPayload"]
  E --> H["Score with the fraud agent"]
  F --> H
  G --> H
  H --> I["Gift card or money order alert attached if triggered"]
  I --> J["Store in event log and decision ledger"]
  J --> K["Push to live stream /events/stream"]
  K --> L["Event Hub screen updates"]
```

### 4.5 Analyst reviews a flagged return

```mermaid
%% flow: 06-analyst-review
flowchart TD
  A["Scored return lands in Review Queue"] --> B["Analyst filters or searches the queue"]
  B --> C["Open the return: signals, score, customer profile, history"]
  C --> D{"Decision"}
  D -->|"Agree"| E["Leave decision as is"]
  D -->|"Disagree"| F["Override approve or deny"]
  D -->|"Needs more info"| G["Escalate or flag"]
  F --> H["Add a note: type, or dictate by voice"]
  G --> H
  H --> I["POST /api/notes checks permission queue:add_note"]
  I --> J["Note saved and shown to the team"]
  J --> K["Action written to audit log"]
  K --> L["Reports and trend charts update"]
```

### 4.6 Merchant onboarding and API keys

```mermaid
%% flow: 07-merchant-tenants
flowchart TD
  A["Admin opens Merchants screen"] --> B["Create tenant: name, platform, plan tier"]
  B --> C["POST /api/tenants with origin and header checks"]
  C --> D["Server provisions tenant and a key starting rfa_live_"]
  D --> E["Key shown once to the admin"]
  E --> F["Merchant calls the API with the key"]
  F --> G["Key pins the merchant ID, quota is consumed"]
  G --> H{"Quota left and tenant active?"}
  H -->|"No"| X["403 suspended or 429 quota"]
  H -->|"Yes"| I["Score using the merchant's own policy"]
  I --> J["Per-merchant metrics updated"]
  A --> K["Rotate key, change plan, suspend tenant, run burst load test"]
```

### 4.7 Alerts

```mermaid
%% flow: 08-alerts
flowchart TD
  A["Decision is deny or abuse signal fires"] --> B{"Which alert?"}
  B -->|"Deny"| C["Build deny email payload"]
  C --> D{"Webhook URL is HTTPS and public?"}
  D -->|"No"| X["Blocked, delivery marked failed"]
  D -->|"Yes"| E["Send to the configured webhook"]
  E --> F["Delivery recorded as delivered or failed"]
  B -->|"Abuse"| G["routeAbuseAlerts chooses team by category and severity"]
  G --> H["Alert shown in Abuse and Refund Intel"]
  H --> I["Status moves routed, acknowledged, resolved"]
  G --> J["Optional webhook to the team"]
```

### 4.8 Changing the rules (policy)

```mermaid
%% flow: 09-policy-rules
flowchart TD
  A["Open Rules and Tests"] --> B["Choose a built-in template or edit weights and thresholds"]
  B --> C["detectRuleConflicts checks for contradictions"]
  C --> D{"Conflicts found?"}
  D -->|"Yes"| E["Show errors and warnings, option to auto-resolve"]
  E --> F["Run built-in test suite of about 150 scenarios"]
  D -->|"No"| F
  F --> G{"All pass?"}
  G -->|"No"| H["Fix settings and re-run"]
  H --> C
  G -->|"Yes"| I["PUT /api/v1/policy applies the new rules"]
  I --> J{"Sandbox allows policy changes?"}
  J -->|"No, default"| X["Blocked and logged as sandbox violation"]
  J -->|"Yes"| K["New policy used for later scoring"]
```

### 4.9 Ghost returns and evidence images

```mermaid
%% flow: 10-ghost-returns-and-images
flowchart TD
  A["Processed returns and warehouse stock updates"] --> B["reconcileGhostReturns compares both lists"]
  B --> C{"Refund issued but item never restocked?"}
  C -->|"No"| D["Return matches, no finding"]
  C -->|"Yes"| E["Finding with bypass type and severity"]
  E --> F["Ghost Return Monitor lists it"]
  F --> G["Analyst can push the finding to the Review Queue"]
  H["Evidence Studio: analyst types an image prompt"] --> I["Prompt-injection scan and hardened prompt built"]
  I --> J{"Gemini key set?"}
  J -->|"No"| X["503 not configured"]
  J -->|"Yes"| K["Gemini creates or edits the image"]
  K --> L["Output sanitised and returned as a safe data URL"]
```

### 4.10 How the audit itself runs

```mermaid
%% flow: 11-audit-workflow
flowchart TD
  A["Day 1: run locally, map modules and routes"] --> B["Day 2: test every API route and every screen"]
  B --> C["Day 3: security: login, roles, MFA, Firestore rules, secrets"]
  C --> D["Day 4: test with client data and logic edge cases"]
  D --> E["Day 5: load check, test gaps, write report"]
  B --> L["Log each bug: title, steps, expected, actual, severity"]
  C --> L
  D --> L
  L --> E
```

---

## 5. How to perform testing

### 5.1 Setup (once)

```bash
cd "/Users/gapple/Desktop/Aqsa Projects/Projects/returns-fraud"
npm run dev
```
Open http://localhost:3000. Keep this terminal open: server errors and request logs appear here. Keep the browser console open (Cmd+Option+J in Chrome): frontend errors appear there.

Your `.env` holds the test keys. To call the API from a second terminal:
```bash
cd "/Users/gapple/Desktop/Aqsa Projects/Projects/returns-fraud"
KEY=$(grep '^FRAUD_AGENT_API_KEY=' .env | cut -d= -f2)
curl -s localhost:3000/api/v1/health
curl -s -H "Authorization: Bearer $KEY" localhost:3000/api/v1/signals | head -c 600
```

Things that will surprise you if you don't know them:
- Sandbox mode is on by default: batch size is capped at 25, policy changes are blocked, and external webhooks are blocked. Change these only through `PUT /api/v1/sandbox-rules` as an MFA-verified admin.
- The server forgets everything on restart (sessions, decisions, notes, tenants). Re-register after every restart.
- To register an admin account you need `MERCHANT_ADMIN_VERIFICATION_KEY` from `.env`.
- Firestore writes only work after you publish [firestore.rules](../firestore.rules) in your Firebase project, and the bootstrap admin email in the rules is hardcoded to the original author's address.

### 5.2 Test method per module

For every module: do the normal case, then the empty case, the oversized case, the malformed case, and the wrong-permission case. Log every failure.

| Module | What to do | What a pass looks like |
| --- | --- | --- |
| Scoring API | Send the 30 client returns with `node audit-data/score_sample.mjs`; then hand-craft requests for each of the 35 signals | Each known fraud pattern triggers its signal; score band matches action |
| Batch | Post 1, 25, 26 and 500 returns | 26 or more rejected in sandbox; results in order; one bad item does not kill the batch |
| Validation | Send missing fields, negative prices, bad dates, huge text, wrong types | 400 with a clear error, never a 500 or a crash |
| Prompt security | Put "ignore previous instructions" and hidden Unicode in reasons and notes | Cleaned or rejected, never passed through |
| Auth | Register, login, wrong password 10 times, expired token, tampered token | Rate limit at the limit; tampered and expired tokens rejected |
| MFA | Enrol, confirm, wrong code, reuse a code | Wrong or reused codes fail |
| QR sign-in | Create session, approve from a second browser, reject, let expire | Only the approved session logs in |
| Roles | Log in as each of the 4 roles and try every screen and action | A role only reaches its `allowedViews` and permissions |
| Tenants | Create a tenant, use its key, rotate it, suspend it, exceed quota | Old key dies on rotation; suspended and over-quota requests refused |
| Rate limiter | Send 150+ requests inside a minute | 429 with Retry-After |
| Webhook in | Send with no signature, wrong signature, valid signature | Only valid signature accepted |
| Events | Post gift card load and money order events, including odd ones | Alerts raised for the patterns; stream updates |
| Alerts | Create a deny webhook to a public test URL and to `http://localhost` | Local and non-HTTPS targets refused |
| Review Queue | Filter, sort, search, tag, flag, override, export CSV | CSV matches the screen; overrides logged |
| Notes and voice | Add note, dictate, upload audio over the size limit | Permission enforced; oversize refused |
| Policy and rules | Change weights, create a conflict, run the built-in suite | Conflicts flagged; suite result matches expectations |
| Reports and analytics | Generate daily report, PDF, charts | Numbers match the queue data |
| Evidence Studio | Generate an image with and without a Gemini key | 503 without key; clean image with key |
| Firestore rules | Try reading and writing each collection as owner, other user, admin | Matches the intent in `security_spec.md` |

### 5.3 Test data

- Client sample: [audit-data/client_sample_returns.csv](../audit-data/client_sample_returns.csv) (30 labelled returns: 14 fraud, 16 legitimate).
- Runner: `node audit-data/score_sample.mjs` prints each decision and precision, recall and false-positive rate.
- Built-in demo data: `src/engine/sampleData.ts`.
- Ask the client for a larger labelled set: 30 rows cannot measure accuracy.

### 5.4 Automated checks that exist today

```bash
npm run lint    # TypeScript type check across the project
```
- Built-in suite: Rules and Tests screen, about 150 scenarios.
- `firestore.rules.test.ts` exists but needs the Firebase emulator to run.
- There is no unit, API or end-to-end test runner configured. Adding one is part of the remediation scope.

### 5.5 Bug log template

| Field | Content |
| --- | --- |
| ID | BUG-001 |
| Area | e.g. Scoring API |
| Title | One line |
| Steps | Exact request or clicks |
| Expected | What should happen |
| Actual | What happened, with log or screenshot |
| Severity | Critical, High, Medium, Low |

---

## 6. Audit findings

The full list of issues, module by module, is in a separate document: **Returns_Fraud_Agent_Audit_Findings.docx** (source: AUDIT_FINDINGS.md). It covers 61 issues (5 Critical, 17 High, 27 Medium, 11 Low, 1 Info), each with plain-English steps to reproduce it and what to screenshot.

The Terminal checks for those issues are in `audit-data/check_findings.mjs`:
```
node audit-data/check_findings.mjs            # run every check
node audit-data/check_findings.mjs API-01     # run one check
node audit-data/check_findings.mjs --reset-queue
```

---

## 7. Getting the flows into Miro

Miro is not connected to this environment, so the board could not be created automatically. Every flow is saved in two forms: a Mermaid file in [flows/](flows/), and a ready-drawn diagram image in [miro-ready/](miro-ready/) (SVG and PNG) that you can drag straight onto a Miro board:

`01-architecture`, `02a-scoring-request-checks`, `02b-scoring-and-outcome`, `03-authentication`, `04-rms-webhook`, `05-event-ingestion`, `06-analyst-review`, `07-merchant-tenants`, `08-alerts`, `09-policy-rules`, `10-ghost-returns-and-images`, `11-audit-workflow`.

To put them in Miro (steps may differ slightly with your Miro version):
1. Open a new board and look for a Mermaid or diagram option in the Create menu or the Apps panel.
2. Paste the contents of one `.mmd` file and insert it. Repeat per flow and place them side by side, one per area as in your reference board.
3. If your plan has no Mermaid support, use Miro's "Map a process" AI and paste the box and arrow text from the `.mmd` file.

You can also preview any flow right now: open this file in VS Code with the Markdown preview (Mermaid support may need an extension), or paste a flow into mermaid.live.
