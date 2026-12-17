# Returns Fraud Agent: the returns issues, explained with screenshots

This document explains the issues found while testing how returns get into the system and how the screens show them. Each section says what we did, shows the screenshot, tells you which numbers to look at, and names the issue ID from the findings document (`AUDIT_FINDINGS_PART2`). The screenshots are exactly as taken on the running app, with no markings, so each section says where to look.

---

## 1. What we did

A test shop called **shop1** was created. Returns were then sent to the app in three ways:

| Return | How it was sent | What it was | What the engine should say |
| --- | --- | --- | --- |
| **T-001** | API, with shop1's key | Wrong size, unopened, clean customer | Score 5, Approve |
| **T-002** | API, with shop1's key | Wardrobing, item opened | Score 45, Manual Review |
| **T-003** | API, with shop1's key | Wardrobing, opened, 2 prior fraud flags | Score 100, Deny |
| **X-001** | API Explorer (admin), no shop ID | Same as T-002 | Score 45, Manual Review |
| **X-002** | API Explorer, with shop1's ID typed in | Same as T-002 | Score 45, Manual Review |
| **X-003** | API Explorer, with a shop ID that does not exist | Same as T-002 | Score 45, Manual Review |
| **R0001 to R0030** | Batch screen, the client's 30 sample returns | Mixed, 14 real frauds | 15 approve, 13 deny, 2 manual review |

So shop1 should end up with **4 returns** (T-001, T-002, T-003 and X-002).

---

## 2. What works: returns reach the queue and are scored correctly

![Review Queue after the three shop returns were sent with the API key](screenshots-returns/01-review-queue-after-shop-returns.png)

**Where to look:**
1. The three rows on the left: **T-003 = 100.0 (Deny)**, **T-002 = 45.0 (Manual Review)**, **T-001 = 5.0 (Approve)**. These match the scores the engine should give.
2. The cards at the top: **3 requests evaluated**, 1 approved, 2 flagged (1 critical), 1 manual review, 1 denied.
3. The green line "Live Feed, +3 arrived, Latest: T-003". The returns arrived in the queue by themselves.

**What this proves:** a shop that sends returns with its key gets correct decisions, and they reach the Review Queue under that shop. This part works.

**Two smaller things visible in the same screenshot (SCORE-12):** the panel on the right labels T-003 as **"ESC-303 Organized Fraud Ring Escalation"**, but it is one customer with two prior fraud flags, not a ring. The alert addresses listed under "Abuse Alerts Routed" end in **@company.com**, which are placeholder addresses from the code, not the client's.

---

## 3. SHOP-10: the shop's return count is doubled

**What is wrong:** the **Queue / Exposure** column in **Admin Panel > Merchants & Quotas** counts every return twice. It adds the copies of the returns held in the browser to the returns scored by the API, and they are the same returns.

**Screenshot A: right after the three returns.**

![Merchants and Quotas: shop1 shows 3 returns and 80 dollars flagged](screenshots-returns/02-merchants-3-returns.png)

Look at the **shop1** row: **3 returns, $80 flagged**. This is correct (T-001, T-002, T-003, and $80 is T-002 plus T-003). The top bar shows **API Traffic 8 / 0**, which counts every API call, including the reads, and not only returns.

**Screenshot B: after opening the Review Queue and Audit Logs, and after X-001 was sent.**

![Merchants and Quotas: shop1 now shows 6 returns](screenshots-returns/03-merchants-6-returns.png)

Look at **shop1: 6 returns**, still **$80 flagged**. Nothing new was sent to shop1, yet its count doubled from 3 to 6. The top bar line "4 workspace + 3 API scored" shows the two kinds of counts being mixed.

**Screenshot C: after X-002 was filed under shop1.**

![Merchants and Quotas: shop1 now shows 8 returns and 120 dollars flagged](screenshots-returns/04-merchants-8-returns.png)

Look at **shop1: 8 returns, $120 flagged**. shop1 really has 4 returns (T-001, T-002, T-003, X-002). The row says 8. One new return moved the count from 6 to 8, which shows every return is counted twice. The money figure ($120) is right, because the code takes the larger of the two numbers for money but adds them for the count.

**Why it matters:** the shop's count is wrong and grows when someone opens other screens. If it were used for billing or plan limits, the shop would be overcharged.

---

## 4. QUEUE-05: the audit log records the same return again every time the page loads

**What is wrong:** the Audit Logs screen is meant to be the trusted record of every decision. Each time the Review Queue loads, it adds the same returns to the audit log again.

**Screenshot A: the top of Audit Logs.**

![Audit Logs showing 9 audited decisions for 3 returns](screenshots-returns/05-audit-logs-9-decisions.png)

Look at the first card: **9 audited decisions ("3 API, 6 Workspace")**. Only 3 returns were sent. Also look at **Denied Decisions 3 (33%)** and **Manual Review 3, $240 flagged value**: the real figures are 1 denied, 1 manual review and $80. The heatmap further down says "6 flagged across 9 audited returns".

**Screenshot B: the same return listed several times.**

![Audit Logs table with T-001, T-002 and T-003 repeated](screenshots-returns/07-audit-logs-repeated-rows.png)

Look at the table. **T-001, T-002 and T-003 each appear several times**: once as **"Server API, rest-api"** at 18:54:47 (the real record) and again as **"Workspace, live-sse-init"** at 18:55:48 and 18:57:19 (copies made when the page loaded).

**Screenshot C: the heatmap and the export.**

![Audit Logs heatmap and the Export CSV button showing 9 rows](screenshots-returns/06-audit-logs-heatmap-export.png)

Look at **"6 flagged / 9 total (66.7%)"** and the **Export CSV (9)** button. An exported file for an auditor would contain 9 rows for 3 returns.

**Why it matters:** the audit record cannot be trusted. It overstates denials and reviews, the fraud heatmap is wrong, and the numbers change on every refresh.

---

## 5. QUEUE-06: the Audit Logs screen ignores the Merchant Scope

![Audit Logs with the scope set to shop1 showing 66 decisions](screenshots-returns/08-audit-logs-66-decisions.png)

**Where to look:**
1. The top-left of the page: **Merchant Scope = shop1**, and the page header also says "shop1".
2. The first card: **66 audited decisions (6 API, 60 Workspace)**, **18 denied**, **29 manual review**, **$7,531 flagged value**.
3. The chart header: "**63 older than 30d**".

shop1 has only 4 real returns. The 66 decisions include the client's 30 sample returns (and copies of them), which do not belong to shop1. The scope label is only a label, and the screen shows every shop's decisions.

**Why it matters:** one shop's view shows other shops' data, and the numbers for the shop are wrong.

---

## 6. API-12: a return can be filed under a shop that does not exist

**Screenshot A: a return sent by the admin with no shop (X-001).**

![API Decision Audit Ledger listing X-001 from the api-explorer next to the three shop returns](screenshots-returns/09-api-ledger-x001.png)

Look at the first row: **X-001, source "api-explorer"**, 45.0, Manual Review. It is in the ledger, but after it was sent the shop1 flagged value did not change (screenshots A and B in section 3), so it belongs to no shop.

**Screenshot B: a return filed with shop1's ID typed in (X-002).**

![API Decision Audit Ledger with five decisions including X-002](screenshots-returns/10-api-ledger-x002.png)

Look at the first row: **X-002**. After it was sent, shop1's flagged value rose by $40 (screenshot C in section 3), so typing the shop's ID into the JSON files the return under that shop. Also note the sample curl command in the same screen uses the address **0.0.0.0:3000**.

**Screenshot C: a shop that does not exist (X-003).**

![API Explorer response: HTTP 200 for a return with merchant_id mch_fake_000000](screenshots-returns/11-fake-shop-accepted.png)

**Where to look:**
1. The green **HTTP 200** at the top of the response, with "quota 149/150".
2. **X-003, Manual Review**, 45 points, "Hold Until Warehouse QC".
3. In the response text: **"merchant_id": "mch_fake_000000"**. No such shop exists (the app has 3 shops).

**What is wrong:** the app checks only the format of the shop ID typed into the JSON, never that the shop exists or is active. A typo, or a suspended shop's ID, files the return under a shop that is not there, with no error.

---

## 7. API-13 and SHOP-11: the Batch screen mixes test data into the live queue

![Review Queue showing the 30 sample returns mixed with the shop's returns](screenshots-returns/12-queue-batch-mixed.png)

**Where to look:**
1. **Merchant Scope = All Merchants (3)** at the top left.
2. The list contains **R0006, R0016, R0027, R0029, R0012, R0004 and R0008** (from the client's 30 sample returns) **and T-003** (a real shop return) together.
3. The live feed says **"+6 arrived, Latest: X-003"**. The server's returns were added back after the batch was loaded.

**What is wrong:**
1. The Batch screen scores in the browser only. Nothing is saved on the server, and a refresh loses the 30 sample returns. It has no shop field.
2. The sample returns have no shop, so the app **guesses** one from the category or store ID, using four old demo shops that no longer exist. That is why they show only under All Merchants and not under shop1, etrt or shop2 (SHOP-11).
3. Test data goes into the same queue and totals as real returns, with no "test" marker.

---

## 8. AI-03: the "machine learning" score is a hand-set formula

The same screenshot as in section 7 shows, in the right-hand panel for **X-003**, a section called **"Machine Learning Features (12)"** with **"ml-gc-risk-v1.0, p=2.7%"** and a score of **2.7 / 100**.

The main score for the same return is **45 (Manual Review)**. Two risk numbers disagree on the same panel. In the code, the "machine learning" score is a formula with weights typed in by hand and no trained model.

---

## 9. Issues found without a screenshot yet

These were confirmed with the live API in a terminal (or in the engine), and a screenshot of the reply can be added.

| ID | Issue | What to capture |
| --- | --- | --- |
| API-14 | The real batch route ignores the shop and accepts a negative price | The batch reply (no `merchant_id`, total value -50) next to the single route refusing it (HTTP 400) |
| API-15 | Bad data (date "banana", quantity -5, typo reason) is approved | The reply for the bad return (200, score 5, Approve) beside the correct one (45, Manual Review) |
| SCORE-08 | A return can carry its own rules | The two replies for V-004 and V-005 (Manual Review and Approve) |
| SCORE-10 | A mistyped reason is scored as harmless | "wardrobbing" (5, Approve) next to "wardrobing" (45, Manual Review) |
| SCORE-11 | No ceiling on instant refunds | The Live Simulator with a price of 99999999 (25, Approve) |
| UX-02 | The Copy Output button does nothing | The Batch screen after clicking Copy Output, with the address bar visible |

---

## 10. Summary

| Issue | Where | What the screenshots show | Severity |
| --- | --- | --- | --- |
| SHOP-10 | Merchants & Quotas | 4 returns shown as 8 | Medium |
| QUEUE-05 | Audit Logs | 3 returns shown as 9 decisions | High |
| QUEUE-06 | Audit Logs | A shop's view shows 66 decisions, from every shop | Medium |
| API-12 | API Explorer | A shop that does not exist is accepted (HTTP 200) | Medium |
| API-13 | Batch screen | Sample data mixed into the live queue; nothing saved | Medium |
| SHOP-11 | Review Queue scope | Returns with no shop are filed under old demo shops | Medium |
| SCORE-12 | Review Queue panel | Placeholder addresses and an "Organized Fraud Ring" label | Low |
| AI-03 | Review Queue panel | A 2.7 "ML" score beside a main score of 45 | Low |
