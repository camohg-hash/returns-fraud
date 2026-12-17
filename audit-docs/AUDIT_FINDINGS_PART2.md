# Returns Fraud Agent: audit findings, part 2 (new issues)

Audit of the "Returns Fraud Agent" (the screens are branded "Tudu"). This document holds the issues found **after** the first findings document (`AUDIT_FINDINGS.md`, issues AUTH-02 to UX-01). Every new issue from now on is written here, not in the first document. Issue numbers continue from the first document (for example SCORE-08).

---

## 1. How to read this document

Each issue has a **Severity**, a **Status**, a **Related to** label, a plain-English explanation, steps to test it, the screenshots to take, and a suggested fix.

**Severity** says how serious it is:
| Severity | Meaning |
| --- | --- |
| Critical | Must be fixed before anyone uses the system. Data can be stolen, changed or lost, or the main function is broken. |
| High | Must be fixed before launch. |
| Medium | Should be fixed soon after launch. It causes wrong results or extra work, but not a breach. |
| Low | Small problem or polish. |
| Info | A note, not a fault. |

**Status** says how sure we are:
- **Confirmed**: we made the problem happen on the running app. The steps below repeat it.
- **Found in code**: we read it in the code. The steps below show how to confirm it before reporting it to the client.

**Related to** names the part of the product an issue is about (for example Admin, Users, Merchant users, Shops, Emails, Authentication & codes, Fraud scoring, Code & deployment).

---

## 2. Summary

21 issues so far (3 High, 12 Medium, 6 Low). This table grows as issues are added.

| ID | Module | Issue | Severity | Status | Related to |
| --- | --- | --- | --- | --- | --- |
| API-12 | Returns | A return can be filed under a shop that does not exist (shop ID is not validated) | Medium | Confirmed | Returns, Shops, API keys & security |
| QUEUE-05 | Audit Logs | The audit log records the same return again every time the page loads | High | Confirmed | Audit Logs, Review Queue, Shops, Data storage |
| QUEUE-06 | Audit Logs | The Audit Logs screen ignores the Merchant Scope and shows every shop's decisions | Medium | Confirmed | Audit Logs, Shops, Roles |
| SHOP-10 | Shops | The shop's return count adds the same returns twice | Medium | Confirmed | Shops, Admin, Data storage |
| SHOP-11 | Shops | A return with no shop is assigned to an old demo shop by guessing | Medium | Confirmed | Shops, Returns, Data storage |
| UX-02 | Batch screen | The Copy Output button does nothing and shows no message | Low | Confirmed | Usability, Returns |
| API-13 | Batch screen | The Batch screen scores in the browser only, has no shop, and mixes test data into the live queue | Medium | Confirmed | Returns, Shops, Data storage |
| API-14 | Returns | The real batch route ignores the shop that sent it and skips the input check | High | Confirmed | Returns, Shops, API keys & security |
| API-15 | Returns | Bad or impossible return data is accepted and scored without any error | Medium | Confirmed | Returns, Fraud scoring |
| SCORE-08 | Fraud scoring | A return can carry its own rules and change the decision | High | Confirmed | Fraud scoring, API keys & security, Shops |
| SCORE-09 | Fraud scoring | A shop's own rules are used on single returns only | Medium | Found in code | Fraud scoring, Shops |
| SCORE-10 | Fraud scoring | A mistyped or missing return reason is scored as harmless | Medium | Confirmed | Fraud scoring, Returns |
| SCORE-11 | Fraud scoring | There is no ceiling on instant refunds for high-value returns | Medium | Confirmed (engine run) | Fraud scoring |
| SCORE-12 | Fraud scoring | Alerts go to placeholder addresses and a single customer is labelled "Organized Fraud Ring" | Low | Confirmed | Fraud scoring, Emails |
| AI-03 | Fraud scoring | The "machine learning" score is a hand-set formula, not a trained model | Low | Found in code | Fraud scoring, AI features |
| AI-04 | AI features | Voice recording (Record) always fails: the Gemini connection uses the wrong API version and the real error is hidden | Medium | Confirmed | AI features, Review Queue, Code & deployment |
| API-16 | Security review | Sign-out does not last, and sessions depend on a secret that is created fresh at every start | Medium | Found in code | Authentication & codes, Code & deployment, Data storage |
| DATA-02 | Security review | Any active user can write false entries into the security audit trail in the database | Medium | Found in rules | Authentication & codes, Data storage, Roles |
| DEPLOY-03 | Security review | The admin's email address is typed into three different files | Low | Found in code | Code & deployment, Admin |
| API-17 | Security review | The API documentation lists only 22 of the 26 routes, and one entry is not a route | Low | Confirmed | Returns, Code & deployment |
| UX-03 | Security review | Some CSV downloads do not protect against spreadsheet formulas, and the Batch CSV can shift columns | Low | Found in code | Usability, Returns |

---

## 3. Findings by module

### 3.1 Returns

**What this module covers:** how a return gets into the system and whether it is saved against the right shop. Returns are sent automatically by the client's connected apps through the API, so no manual entry form is needed (the product is meant to connect to third-party apps).

#### API-12: A return can be filed under a shop that does not exist (shop ID is not validated)

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (on screen, in the API Explorer) | Returns, Shops, API keys & security |

**Where:** **Admin Panel > API, RMS & Batch**, endpoint **Score single return** (`POST /api/v1/returns/score`). The same code is used when a general (non-shop) API key is used.

**What is wrong:** the shop ID typed into the return's JSON (`merchant_id`) is only checked for its **format** (letters, numbers, underscore). The app never checks that the shop **exists**, and never checks that it is **active**. Return **X-003** was sent with a shop that does not exist:

| What was sent | What happened |
| --- | --- |
| `"merchant_id":"mch_fake_000000"` (no such shop; the app has 3 shops: etrt, shop1, shop2) | **HTTP 200**, scored **45, Manual Review, Hold Until Warehouse QC**, saved in the API ledger with source `api-explorer`. The reply repeats `"merchant_id": "mch_fake_000000"`. No error and no warning. |

For comparison, the **X-Merchant-Id header** on the same API **is** checked. An unknown shop in the header gives the error `TENANT_NOT_FOUND` (404), and a suspended shop gives `TENANT_SUSPENDED` (403). So the check exists in the code, but not for the same shop ID typed in the body (`server.ts`, `bodyMerchantId`, which uses only `MERCHANT_ID_REGEX`).

A return pasted into the **API Explorer** with no shop ID at all (return **X-001**) is also saved, under no shop: the shop's flagged value did not change, and the fleet total rose by $40.

**Why it matters:**
1. **A typo files returns under nobody.** If a shop ID is mistyped, the return is scored and stored for a shop that is not there. It does not appear in any real shop's count, and no error tells the person.
2. **A suspended shop could still get returns.** The suspend check is skipped for the ID in the body (found in code, not yet tested).
3. **Wrong history.** The return is stored in the decision ledger and the audit log with a made-up shop, so reports by shop will not add up.
4. **The shop-key route is not affected**, because there the shop comes from the key itself. The gap is on the admin and general-key route, which is why the severity is Medium and not High.

**How to test (on screen):**
1. Sign in as admin. Open **Admin Panel > API, RMS & Batch** and choose **Score single return**.
2. Paste this JSON and click **Send Request**:
```json
{"request_id":"X-003","merchant_id":"mch_fake_000000","order_id":"O-X3","order_date":"2026-11-01","return_date":"2026-11-05","reason":"wardrobing","opened":true,"original_packaging":true,"customer":{"customer_id":"C-X3","email":"d@example.test","account_created":"2024-01-15","lifetime_orders":20,"lifetime_returns":1,"prior_fraud_flags":0,"returns_last_90_days":0},"items":[{"sku":"SHIRT-1","name":"Cotton shirt","category":"apparel","unit_price":40,"quantity":1}]}
```
3. The reply is **HTTP 200** with a score, and `merchant_id` is `mch_fake_000000`.
4. Open **Merchants & Quotas**. There are still only the real shops, and no count changed.
5. Scroll to **API Decision Audit Ledger**. **X-003** is listed.
6. For the suspended case: suspend a shop, then send a return with that shop's `merchant_id` in the body. Check whether it is refused (it should be) or scored.

**Screenshots:** the reply with HTTP 200 and `mch_fake_000000`, and **Merchants & Quotas** showing only the 3 real shops.

**Suggested fix:**
1. When a `merchant_id` comes in the JSON, look it up exactly as the header route does. Refuse an unknown shop with **404 TENANT_NOT_FOUND** and a suspended shop with **403 TENANT_SUSPENDED**.
2. In the API Explorer, show a **list of real shops** to choose from, so the admin does not type an ID by hand.
3. Apply the same check to the batch and webhook routes (to be confirmed in code and on screen).
4. Add tests: unknown shop (404), suspended shop (403), valid shop (200).

Estimated effort: about 2 to 3 hours for the check and its tests.

---

#### API-14: The real batch route ignores the shop that sent it and skips the input check

| Severity | Status | Related to |
| --- | --- | --- |
| High | Confirmed (live API call with a shop key) | Returns, Shops, API keys & security |

**Where:** `POST /api/v1/returns/batch`, called with a shop's API key. (This is the server's batch route, not the Batch screen in the browser, which is API-13.)

**What is wrong:** a single return sent with a shop key is tied to that shop. A batch sent with the **same key** is not. Two returns (**B-001** and **B-002**) were sent in one batch with shop1's key:

| Check | Single route (`/returns/score`) | Batch route (`/returns/batch`) |
| --- | --- | --- |
| Which shop the return is filed under | shop1 (`merchant_id` is set from the key) | **None.** `merchant_id` is empty on both returns. |
| Shop's own fraud rules used | Yes (`getMerchantPolicy`) | **No**, the global rules (see SCORE-09) |
| Shop's counts and quota figures updated | Yes (`recordTenantDecisionMetric`) | **No** |
| Return with a negative price (-50) | Refused: HTTP 400, "unit_price must be a non-negative number" | **Accepted**: scored, with a total value of **-50** |
| Other checks (customer ID, up to 100 items, return ID length) | Checked | **Not checked** (only that return ID, customer and items exist) |

The batch decisions are saved in the API ledger, but with no shop. They never show up in the shop's own counts or scope.

**Why it matters:**
1. A shop that sends its history or a day's returns as a batch has them filed under nobody. Its dashboards, counts and plan figures do not include them.
2. The batch is scored with the global rules and not the shop's own rules, so a shop with custom limits gets the wrong decisions.
3. A negative price is accepted, which lowers the totals and the flagged value. Bad data that is refused on one route goes in through the other.
4. The same shop key gets different treatment depending on which route it calls, which is hard to see and hard to debug.

**How to test (live API):**
1. Create a shop and copy its key (see the shop flow test), then run in a terminal:
```bash
KEY=rfa_live_PASTE_YOUR_KEY_HERE
curl -s -X POST http://localhost:3000/api/v1/returns/batch \
 -H "Authorization: Bearer $KEY" -H "Content-Type: application/json" \
 -d '{"requests":[{"request_id":"B-001","order_date":"2026-11-01","return_date":"2026-11-05","reason":"wardrobing","opened":true,"original_packaging":true,"customer":{"customer_id":"C-B1","email":"a@example.test","account_created":"2024-01-15","lifetime_orders":20,"lifetime_returns":1,"prior_fraud_flags":0,"returns_last_90_days":0},"items":[{"sku":"S1","name":"Cotton shirt","category":"apparel","unit_price":40,"quantity":1}]},{"request_id":"B-002","order_date":"2026-11-01","return_date":"2026-11-05","reason":"wardrobing","opened":true,"original_packaging":true,"customer":{"customer_id":"C-B2","email":"a@example.test","account_created":"2024-01-15","lifetime_orders":20,"lifetime_returns":1,"prior_fraud_flags":0,"returns_last_90_days":0},"items":[{"sku":"S1","name":"Cotton shirt","category":"apparel","unit_price":-50,"quantity":1}]}]}'
```
2. The reply is HTTP 200 with two decisions. B-002's total value is **-50**.
3. In **Review Queue**, set **Merchant Scope** to the shop. B-001 and B-002 do not appear under it (they show only under All Merchants).
4. Send the same B-002 with the single route (`/api/v1/returns/score`, adding `"order_id":"O-B2"`). It is refused with HTTP 400.

**Screenshots:** the batch reply (negative total value, no `merchant_id`), the same return refused by the single route, and the Review Queue scoped to the shop without B-001 and B-002.

**Suggested fix:**
1. In the batch route, set `merchant_id` on every return from the key (or header), exactly as the single route does, and refuse a different shop ID in the body.
2. Use the shop's own rules for the batch, and record the shop's counts and quota for every item.
3. Run the same input check (`validateCanonicalRequest`, improved as in API-15) on every item of a batch. Refuse the whole batch, or report each bad item by position.
4. Do the same for the webhook routes. Put the shop and rules logic in one shared function used by every route.
5. Add tests: a batch of 3 for a shop gives 3 returns in that shop's count, with the shop's rules, and a bad item is refused.

Estimated effort: about 1 day, together with SCORE-09.

---

#### API-15: Bad or impossible return data is accepted and scored without any error

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (live API call with a shop key, and an engine run) | Returns, Fraud scoring |

**Where:** `POST /api/v1/returns/score` (single route), and the batch route even more so.

**What is wrong:** the server's input check (`validateCanonicalRequest`) covers only four things: the return ID, the customer ID, at least one item, and a price that is not negative. Anything else goes straight to the scoring engine, which quietly ignores what it cannot read. A single return with **three** wrong values (return **V-001**: date `"banana"`, quantity **-5**, reason typed `"wardrobbing"`) came back as **HTTP 200, score 5, Approve**, with no warning. The same return with correct values scores 45 and goes to manual review.

Results from the scoring engine for other bad values (each started from a normal return):

| What was sent | Result |
|---|---|
| Return date **before** the order date | Scored 45 as if normal, no error |
| Return or account date as text (`"banana"`, `"not a date"`) | Date checks silently skipped |
| No dates at all | Score 5, Approve |
| Quantity **-5** or **0** | Score 5, Approve |
| More returns (9) than orders (2), or negative counts | Score 5, Approve |
| Email `"not-an-email"` | Score 5, Approve |
| Reason made up or missing | Score 5, Approve (see SCORE-10) |
| Prior fraud flags as text `"2"` | Counted as 2 |

**Why it matters:**
1. A shop's system with a small bug (wrong date format, a missing field) gets decisions that look normal, so the mistake can run for weeks before anyone notices.
2. Fraud checks that depend on dates (return window, wardrobing time) are silently switched off for that return.
3. A negative or zero quantity makes the return's value wrong, so totals and flagged value are wrong.
4. Bad data hides fraud: the return that should have gone to review is approved with an instant refund.

**How to test (live API):**
1. With a shop key, send a return with `"return_date":"banana"`, `"quantity":-5` and `"reason":"wardrobbing"` to `/api/v1/returns/score` (use the normal return from the shop flow test and change those three values).
2. The reply is HTTP 200, score 5, Approve. Compare with the normal wardrobing return (score 45, Manual Review).

**Screenshots:** the reply for the bad return (200, 5, Approve) next to the reply for the correct one (45, Manual Review).

**Suggested fix:**
1. Validate every field: dates must be real dates and the return date must not be before the order date, quantity must be a whole number of 1 or more, counts must be zero or more, the reason must be one of the allowed values, and the email must look like an email.
2. Refuse a bad return with a clear error that names the field (HTTP 400), the way unit price is already refused.
3. Run the same check on the batch route, the webhooks and the forms.
4. Return a clear list of every problem, not only the first.
5. Add a test for each rule.

Estimated effort: about 1 day.

---

### 3.2 Audit Logs

**What this module covers:** the **Audit Logs** tab in the left menu, which is the record of every decision the system made. It is meant to be the trusted history that a compliance check or a dispute relies on.

#### QUEUE-05: The audit log records the same return again every time the page loads

| Severity | Status | Related to |
| --- | --- | --- |
| High | Confirmed (on screen, with a shop key) | Audit Logs, Review Queue, Shops, Data storage |

**Where:** left menu **Audit Logs** (with the merchant scope set to the test shop, `shop1`), and the **Review Queue** tab, which causes it.

**What is wrong:** three returns were sent once each through the API with the shop key: **T-001**, **T-002** and **T-003**. The **Audit Logs** tab shows **9 audited decisions**, not 3. Each return is listed three times:

| Time (UTC) | Return | Origin shown | What it really is |
| --- | --- | --- | --- |
| 18:54:47 | T-001, T-002, T-003 | Server API, `rest-api` | **The real record**, made once by the API call |
| 18:55:48 | T-001, T-002, T-003 | Workspace, `live-sse-init` | A copy made when the page loaded |
| 18:57:19 | T-001, T-002, T-003 | Workspace, `live-sse-init` | Another copy, made on the next page load |

Because of this, the numbers at the top of the **Audit Logs** tab are wrong:

| Figure | Shown | Correct |
| --- | --- | --- |
| Audited Decisions | 9 ("3 API, 6 Workspace") | 3 |
| Denied Decisions | 3 (33%) | 1 (T-003) |
| Manual Review | 3, "$240.00 flagged value" | 1 (T-002), $40 |
| Fraud Heatmap | "6 flagged across 9 audited returns", 66.7%, $240 at risk | 2 flagged out of 3, $80 |
| Export CSV | 9 rows | 3 rows |

The **Review Queue** tab shows the right figures (3 evaluated, 1 approved, 1 manual review, 1 denied), because the queue list removes duplicates by return ID. So two tabs of the same app disagree about the same three returns.

**Why it happens (found in the code):**
1. When the Review Queue opens its live feed (a page load, a refresh or a reconnect), the server sends back all the stored returns (`QueueView.tsx`, the `init` event, source label `live-sse-init`).
2. For each one, `handleIngestIncomingRequests` calls `appendAuditEntry` (`App.tsx`). That function always adds a **new** entry with a new `ws_` ID. It never checks whether that return already has an entry.
3. The list of returns is merged by ID, so the queue looks right. The audit entries are not.
4. These extra entries are kept only in the browser and are cut off at the last **300**, so a busy shop would silently lose its oldest entries from the screen.
5. Each of these entries also shows a fixed **3.00 ms** latency, which is a number written in the code, not a measurement.

**Why it matters:**
1. The audit log is the compliance record, and it can't be trusted. It overstates denials and reviews, and a refresh changes the totals.
2. The fraud heatmap, the flagged value and the average score are all computed from the duplicates, so the dashboards show fraud rates about three times too high for the same returns.
3. An exported CSV or JSON for an auditor or a dispute would contain invented rows.
4. The more people open the page, the worse it gets.

**How to test (on screen):**
1. Create a shop (**Admin Panel > Merchants & Quotas**) and send the three returns T-001, T-002 and T-003 with its API key (see the shop flow test, Method 1).
2. Set **Merchant Scope** (top of the left menu) to that shop.
3. Open **Review Queue**. It shows 3 returns.
4. Open **Audit Logs** and write down **Audited Decisions**. Take a screenshot.
5. Refresh the browser (Cmd + R), open **Review Queue**, then **Audit Logs** again. **Audited Decisions** has gone up by 3 (for example from 6 to 9, and then to 12).
6. In the log table, T-001, T-002 and T-003 each appear several times, once with origin **Server API** and the others with origin **Workspace**.

**Screenshots:**
1. The **Audit Logs** top bar showing 9 decisions ("3 API, 6 Workspace").
2. The log table with T-001, T-002 and T-003 repeated.
3. The **Review Queue** tab showing 3 evaluated for the same shop.

**Suggested fix:**
1. When a return arrives from the server feed, only add an audit entry if no entry with that return's ID (and its server decision ID) already exists. Better, show the server's own decisions in the audit log and do not create copies in the browser at all.
2. Build the **Audit Logs** tab from the server's decision record (the `/api/v1/decisions` list), so it is the same for every user and survives a refresh.
3. Replace the fixed 3 ms with the real latency, or hide the column for entries that have none.
4. Do not cut the log at 300 entries in the browser. Page through it from the server.
5. Add a test: send 3 returns, reload the page 3 times, and check the log still shows 3.

Estimated effort: about 1 day for the duplicate check, and about 2 more days if the log is moved to the server (together with the database work in DATA-01 of the main document).

---

#### QUEUE-06: The Audit Logs screen ignores the Merchant Scope and shows every shop's decisions

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (on screen) | Audit Logs, Shops, Roles |

**Where:** left menu **Audit Logs**, with **Merchant Scope** (top of the left menu) set to a single shop.

**What is wrong:** with the scope set to **shop1**, the Audit Logs header says "shop1", but the screen shows **66 audited decisions** ("6 API, 60 Workspace"), **18 denied**, **29 manual review**, an average score of 45.3 and **$7,531 flagged value**. shop1 has only 4 real returns (T-001, T-002, T-003 and X-002). The 30-day chart also shows "63 older than 30d" and bars for 14 November. Those come from the client's 30 sample returns, which do not belong to shop1. So the "shop1" label is only a label: the screen is not filtered.

**Why it happens (found in the code):** in `App.tsx` the Review Queue, Risk Overview, Abuse & Refund Intel and Admin Panel screens are given rows filtered by the scope (`scopedRows`, which uses `resolveRequestMerchantId`). The Audit Logs screen is given the whole list (`workspaceLogs`) and is never told which shop is selected (`AuditLogsView` has no merchant scope input).

**Why it matters:**
1. A person who selects one shop sees every other shop's decisions, customer emails and values. With real shops, that leaks one shop's data into another shop's view, which matters most if a shop's own staff are ever given this screen.
2. The numbers shown for the selected shop are wrong (see also QUEUE-05, which makes them larger still).
3. The Review Queue and Merchants & Quotas screens honour the scope and Audit Logs does not, so two screens disagree about the same shop.

**How to test (on screen):**
1. Open **Review Queue** and, with the scope on **shop1**, note the **Requests Evaluated** number (shop1 has 4 returns).
2. Open **Audit Logs** without changing the scope. Note **Audited Decisions**, **Denied** and **Manual Review**.
3. The Audit Logs numbers are far above shop1's. Return IDs such as R0001 to R0030 (the sample batch) show in the table even though they do not belong to shop1.
4. Change the scope to **shop2** (which has 0 returns) and open **Audit Logs** again. The same numbers are shown.

**Screenshots:** Audit Logs with the scope on shop1 showing 66 decisions, and the Review Queue with the scope on shop1 showing 4.

**Suggested fix:**
1. Filter the Audit Logs (the browser list and the server list) by the selected shop, using the same rule as the other screens.
2. Say clearly in the header what is shown ("All shops" or the shop's name), and only show a shop label when it is applied.
3. Make the server's decision list return only the signed-in person's shop for shop-level users.
4. Add a test: with the scope on a shop that has no returns, Audit Logs shows 0.

Estimated effort: about half a day.

---

### 3.3 Shops

**What this module covers:** the **Merchants & Quotas** tab (Admin Panel), where shops are created and where each shop's plan, limits and counts are shown.

#### SHOP-10: The shop's return count adds the same returns twice

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (on screen, with a shop key) | Shops, Admin, Data storage |

**Where:** **Admin Panel > Merchants & Quotas**, table **Merchant Fleet Directory**, column **Queue / Exposure**, row **shop1**.

**What is wrong:** three returns were sent to the shop `shop1` once each with its API key: **T-001**, **T-002** and **T-003**. The shop's row first showed **3 returns**. After the **Review Queue** and **Audit Logs** tabs were opened (and one return was sent from the API Explorer with no shop), the same row showed **6 returns**. Nothing new was sent to `shop1`.

| Place | Shown | Correct |
| --- | --- | --- |
| shop1, **Queue / Exposure**, first look | 3 returns, $80 flagged | 3 returns, $80 |
| shop1, **Queue / Exposure**, after opening Review Queue and Audit Logs | **6 returns**, $80 flagged | **3 returns**, $80 |
| Top bar, **Fleet Flagged Exposure** | $120 ("4 workspace + 3 API scored") | $80 for shop1, plus $40 for the return with no shop (X-001) |
| shop1, **Queue / Exposure**, after one more return (X-002) was filed under it from the API Explorer | **8 returns**, $120 flagged | **4 returns** (T-001, T-002, T-003, X-002), $120 |

The last row shows the problem clearly: one new return moved the count from 6 to 8, so each return is counted exactly twice.

**Why it happens (found in the code):** `MerchantsScaleView.tsx`, line 1001, works out the count as:

`returns = (copies of the shop's returns held in the browser queue) + (returns scored through the API for the shop)`

The browser queue copies come from the same three API returns (the Review Queue pulls them from the server). So each return is counted once from each side. The flagged **dollar value** does not have this problem, because the code takes the larger of the two numbers instead of adding them, which is why it stayed at $80. The count was never given the same treatment.

**Why it matters:**
1. The shop's count is wrong and it grows when someone opens other tabs, so two people can see different numbers for the same shop.
2. If this count is ever used for billing, plan limits or reports (see SHOP-06), the shop would be over-charged or its usage overstated.
3. It is the same pattern as QUEUE-05 (the same return counted again), which shows the screens are not built on one shared record of returns (see DATA-01 in the main document).
4. The summary line "4 workspace + 3 API scored" also mixes two kinds of counts, so the reader cannot tell how many returns the shop really has.

**How to test (on screen):**
1. Create a shop in **Admin Panel > Merchants & Quotas**. Write down its **Queue / Exposure** (0 returns).
2. Send three returns with the shop's API key (see the shop flow test, Method 1).
3. Look at the shop row. Write down the count and take a screenshot (3 returns).
4. Open **Review Queue** (scope set to this shop), then **Audit Logs**, then go back to **Merchants & Quotas**.
5. The count now says **6 returns** (or more), although only 3 were sent. Take a second screenshot.
6. Compare with **Audit Logs > API Decision Audit Ledger** (**API, RMS & Batch** tab), which lists 3 decisions for the shop.

**Screenshots:** the shop row at 3 returns, the same row at 6 returns, and the API ledger showing only 3 decisions for the shop.

**Suggested fix:**
1. Count each return once, by its return ID, across the server record and the browser queue. A return that exists in both is one return.
2. Better: take the shop's counts only from the server's decision record, and use the browser queue only for what is on the screen.
3. Make **Fleet Flagged Exposure** and the "workspace + API scored" line use the same rule, and say in plain words what each number counts.
4. Add a test: send 3 returns to a shop, open every tab, and check the shop's count is still 3.

Estimated effort: about half a day for the count itself. The server-record version belongs with the database work in DATA-01 and QUEUE-05.

---

#### SHOP-11: A return with no shop is assigned to an old demo shop by guessing

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (on screen, with the 30 sample returns) | Shops, Returns, Data storage |

**Where:** every screen that filters by the **Merchant Scope** (Review Queue, Risk Overview, Abuse & Refund Intel, Admin Panel counts).

**What is wrong:** when a return has no shop ID (the client's 30 sample returns, or X-001 from the API Explorer), the app does not leave it "unassigned". It **guesses a shop** from the store ID or the item category (`engine/tenants.ts`, `resolveRequestMerchantId`):

| If the return has | It is filed under |
| --- | --- |
| a store ID containing DAL, HOU or POS | `mch_summit_retail` |
| first item category apparel or jewelry | `mch_atelier_moda` |
| first item category general or home | `mch_harbor_home` |
| anything else | `mch_nordic_tech` |

These four are the **old built-in demo shops**. They no longer exist in the shop list (the demo shops were switched off for the audit), but the guessing rule is still in the code.

**What was confirmed on screen:** the 30 sample returns (R0001 to R0030) show in the Review Queue only under **All Merchants**. They do not show under **shop1**, **etrt** or **shop2**, and no shop's count in Merchants & Quotas changed. So the sample returns belong to shops that are not in the list.

**Why it matters:**
1. Returns with no shop are filed under made-up shops, silently, so nobody can tell which shop a return belongs to.
2. The same return is filed under a different "shop" depending on its category, so results change when the item changes.
3. The "All Merchants" totals include returns that no real shop owns. The dashboards look busier than the real shops are.
4. After the real shops are loaded and the demo shops are removed, the old demo shop names still appear in the code and in reports.

**How to test (on screen):**
1. Open **Admin Panel > API, RMS & Batch**, scroll to **Batch Input JSON**, upload `audit-data/client_sample_batch.json`, and click **Load into Queue**.
2. Open **Review Queue** with the scope on **All Merchants**. R0001 to R0030 show.
3. Change **Merchant Scope** to **shop1**, then **etrt**, then **shop2**, and open the Review Queue each time. The R-numbers are not there.
4. Open **Admin Panel > Merchants & Quotas**. No shop's count changed.

**Screenshots:** the Review Queue with All Merchants (R-numbers shown), the Review Queue with shop1 (R-numbers not shown), and Merchants & Quotas.

**Suggested fix:**
1. Do not guess. Show a return with no shop as **"Unassigned"**, in its own group, and let the admin assign it to a real shop.
2. Remove the four demo shop IDs and the category rules from the code.
3. Make the shop required for any return saved for a shop (see API-12).
4. Add a test: a return with no shop is "Unassigned" and does not count towards any real shop.

Estimated effort: about 3 to 4 hours.

---

### 3.4 Batch screen

**What this module covers:** the **Batch Input JSON** section of **Admin Panel > API, RMS & Batch**, where many returns are pasted or uploaded and scored at once.

#### UX-02: The Copy Output button does nothing and shows no message

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Confirmed (on screen) | Usability, Returns |

**Where:** **Admin Panel > API, RMS & Batch > Batch Input JSON**, button **Copy Output** above the **CLI Batch Output** panel.

**What is wrong:** with the client's 30 sample returns loaded, clicking **Copy Output** copies nothing. The button does not change to "Copied" and no error is shown, so the person cannot tell that it failed. The sister button **Download CSV** works.

**What was confirmed on screen:**
| Button | Result |
| --- | --- |
| **Copy Output** | Does nothing, no message |
| **Download CSV** | Works. The file has 30 rows (columns: request_id, action, risk_score, raw_score, total_value, signals). Totals: **15 approve, 13 deny, 2 manual review**, total value **$9,146.48**. This matches the scoring engine. |

**Why it happens (found in the code):** `handleCopyCli` in `BatchView.tsx` calls the browser's clipboard (`navigator.clipboard.writeText`) inside a `try`. If the browser refuses, the `catch` block does nothing at all: it does not show an error and does not use a fallback. Browsers refuse the clipboard on pages that are not "secure", which means any address that is not `https://` or `http://localhost` (for example `http://0.0.0.0:3000` or a network address like `http://192.168.1.20:3000`). The page generates the sample curl command from the address the page is opened at, and that sample showed `http://0.0.0.0:3000`, so the page was most likely open at that address. **This cause is not yet confirmed**: re-test with the page open at `http://localhost:3000` (see test below).

The same clipboard call is used in 12 places in the app (Copy Output, Copy Code, Copy JSON, Copy Key on Merchants & Quotas, the queue and audit log copy buttons, MFA, Event Hub, Email Reports, Image Studio, and others). Copy Key is already reported as SHOP-02 in the main document. The others have not been tested one by one.

**Why it matters:**
1. A person pastes after clicking Copy and gets the old clipboard text, for example an old key, into a report or a command, without knowing.
2. Copy Key is on a screen where a key is shown only once (SHOP-02), so a silent failure can cost a person that key.
3. The app is meant to be reached at a company address (https), where this would work, but local testing, an office network address or a plain http test server all hit the problem.

**How to test (on screen):**
1. Open **Admin Panel > API, RMS & Batch**, scroll to **Batch Input JSON**, and click **Upload JSON File**. Choose the client's 30 returns (`audit-data/client_sample_batch.json`).
2. Click **Copy Output**. Nothing changes, and there is no message.
3. Open a text editor and paste (Cmd + V). The old clipboard content comes out, and not the batch output.
4. Click **Download CSV**. A file with 30 rows downloads.
5. Check the address bar. If it says `0.0.0.0` or a network address, close the tab and open `http://localhost:3000`, sign in again and repeat step 2. If Copy Output now works, the cause is the page address.

**Screenshots:** the Batch screen after clicking Copy Output (no "Copied" message), the address bar, and the CSV open in a spreadsheet.

**Suggested fix:**
1. Show a message when copying fails (for example "Copy failed. Select the text and press Cmd + C"), and show "Copied" only when it worked.
2. Add a fallback that works on any address: select the text and use the older copy command (`document.execCommand('copy')`), or show the text in a box for manual copying.
3. Put the copy code in one shared helper, and use it for all 12 copy buttons, so the fix is made once.
4. Add a note in the setup guide: use `http://localhost:3000` or https.

Estimated effort: about 2 to 3 hours.

---

#### API-13: The Batch screen scores in the browser only, has no shop, and mixes test data into the live queue

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (on screen, with the client's 30 sample returns) | Returns, Shops, Data storage |

**Where:** **Admin Panel > API, RMS & Batch > Batch Input JSON**, buttons **Upload JSON File** and **Load into Queue**.

**What is wrong:** the Batch screen looks like a way to score a batch of returns for the business, but it works only inside the browser:

| What the screen does | What was found |
| --- | --- |
| Scores the batch | In the browser (`BatchView.tsx`), with no call to the server. Nothing is saved in the API ledger. |
| Which shop | There is **no shop picker** and no shop field. See SHOP-11 for where such returns end up. |
| **Load into Queue** | The button's code **replaces** the queue with the batch. The green message "Replaced queue with N requests" was **not seen** by the tester. The code shows it for only 2.4 seconds. |
| What happens next | The live feed adds the server's returns back within seconds ("+6 arrived, Latest: X-003"), so the Review Queue shows the 30 sample returns **and** the shop's real returns together under All Merchants. |
| Audit entries | Only the **first 25** returns of a batch get an audit entry (`handleImportBatchToQueue`, `imported.slice(0, 25)`), so a batch of 30 is logged as 25. |
| After a browser refresh | The 30 sample returns are **gone** (they were never saved). |
| Bad input | Error messages for an empty array, a missing field and broken JSON work, which is the one thing that passed. |

**Why it matters:**
1. A person could think a batch was processed for a shop, when nothing was saved and no shop was involved.
2. Test or sample data goes straight into the same queue and totals as the shop's real returns, and there is no "test" marker and no way to take it out except a refresh.
3. The audit log shows 25 entries for a 30-return batch, so the record is incomplete.
4. The message that confirms the action disappears after 2.4 seconds, so a person can miss it (see UX-01).
5. The real batch route on the server (`POST /api/v1/returns/batch`) is a different thing and is not used by this screen.

**How to test (on screen):**
1. Open the Batch section and click **Upload JSON File**. Choose `audit-data/client_sample_batch.json` (30 returns).
2. The table fills in at once. Click **Load into Queue** while watching the left of the button. No message is seen, or only for about 2 seconds.
3. Open **Review Queue** with the scope on **All Merchants**. The 30 returns show together with the shop's returns.
4. Open **Audit Logs**, note **Audited Decisions**, click **Load into Queue** again and note the number. It rises by 25, not 30.
5. Refresh the browser. The 30 sample returns are gone.

**Screenshots:** the Batch screen after clicking Load into Queue, the Review Queue with the sample and shop returns mixed, and the same queue after a refresh.

**Suggested fix:**
1. Add a **shop picker** to the Batch screen and send the batch to the server (the real batch route), so it is saved and counted for that shop.
2. Mark a batch run as "test" or "import" when it is only a trial, and keep test data out of the live queue and totals.
3. Ask for confirmation before replacing the queue, and show the result message until it is dismissed.
4. Write an audit entry for every return in the batch, not only the first 25.
5. Add a test: a batch of 30 gives 30 saved decisions for one shop, and a refresh does not lose them.

Estimated effort: about 1 day for the shop picker and the audit fix, plus about 1 day if the screen is moved to the real batch route.

---

### 3.5 Fraud scoring and rules

**What this module covers:** how a return becomes a score and a decision, which rules are used, and what the app says about the result.

#### SCORE-08: A return can carry its own rules and change the decision

| Severity | Status | Related to |
| --- | --- | --- |
| High | Confirmed (live API call with a shop key) | Fraud scoring, API keys & security, Shops |

**Where:** `POST /api/v1/returns/score`, and the batch and webhook routes, with any valid API key.

**What is wrong:** the call accepts an extra `config` section inside the return. The server merges it over the current rules (`sanitizeRuleConfig(body.config, ...)`) and uses it for that return. It can set the review limit (1 to 99), the deny limit (up to 100), the high-value amount and the points for each signal. So the caller decides how strict the check is on the caller's own return.

The same return, sent twice with shop1's key:

| Return | What was added | Result |
|---|---|---|
| **V-004**: wardrobing, item opened, clean customer | nothing | **45, Manual Review**, hold payout until warehouse check |
| **V-005**: the same return | `"config":{"manualReviewThreshold":99,"denyThreshold":100}` | **45, Approve, release instant refund** |

The score is the same (45). Only the limits changed, so a return that should be held is approved with an instant refund.

**Why it matters:**
1. A shop, or anyone who has or steals a shop key, can send returns that always pass, by adding two numbers. The whole fraud check can be switched off per return.
2. The saved record shows "Approve", and nothing says that the rules were changed by the caller.
3. The shop's own rules and the platform's rules (set by the admin) are not the only authority, because each call can override them.
4. It also makes the Rules screen less meaningful, since callers can ignore it.

**How to test (live API):**
1. With a shop key, send a wardrobing return with the item opened and a clean customer (see the shop flow test, return 2). The result is 45, Manual Review.
2. Send the same return again with a new `request_id` and add `"config":{"manualReviewThreshold":99,"denyThreshold":100}` next to `request_id`. The result is **45, Approve**, with the refund gate "release instant".

**Screenshots:** both replies, showing the same score and the two different decisions.

**Suggested fix:**
1. Do not accept `config` on any route called with a shop key or a general key. Allow it only from the signed-in admin, and only on the explorer or simulator routes meant for trials.
2. Use the shop's own saved rules (SCORE-09) or the platform rules, and nothing from the request.
3. If a caller does send `config`, refuse the call with a clear error, or ignore it and say so in the reply.
4. Add a test: the same return with and without `config` gives the same decision.

Estimated effort: about 2 to 3 hours.

---

#### SCORE-09: A shop's own rules are used on single returns only

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Found in code | Fraud scoring, Shops |

**Where:** each shop has its own review limit, deny limit and high-value amount (**Merchants & Quotas**, column **Isolated Policy**).

**What is wrong:** only the single route reads the shop's rules (`getMerchantPolicy` in `/api/v1/returns/score`). The batch route (`configObj ?? activePolicy`) and the webhook route (`activePolicy`) use the global rules and ignore the shop's. A shop with stricter or looser limits gets the global limits on every batch and webhook return.

**Why it matters:**
1. The shop thinks its own rules apply to everything it sends. They apply to single calls only.
2. The same return gets different decisions depending on which route carried it.
3. It goes together with API-14 (the batch route does not know the shop at all).

**How to test:** this needs a shop with rules that differ from the platform's. (1) In **Merchants & Quotas** set the shop's review limit to a very high number. (2) Send a wardrobing, opened return with the shop key to the single route: it is approved. (3) Send the same return in a batch with the same key: it goes to manual review. This one is **not yet tested** on the live app, because it needs the admin to change a shop's rules.

**Suggested fix:** use one shared function that loads the shop from the key and its rules, used by the single, batch and webhook routes. Add a test that sends the same return on all three routes and checks that the decision is the same.

Estimated effort: about 3 to 4 hours, together with API-14.

---

#### SCORE-10: A mistyped or missing return reason is scored as harmless

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (engine run, and live call V-001) | Fraud scoring, Returns |

**Where:** the `reason` field of any return, on every route.

**What is wrong:** the reasons are matched exactly. An unknown or missing reason scores **5 points, Approve, release instant**. A shop that sends `"wardrobbing"` (one extra letter), `"Wardrobing "` (a trailing space) or its own wording gets no check for wardrobing, even if the item was opened. The correct `"wardrobing"` scores **45 and goes to manual review**.

**Why it matters:** shops use their own words for reasons, so many returns can slip through as harmless. Fraud that the rules were built to catch passes without any message.

**How to test:** with a shop key, send the wardrobing return with `"reason":"wardrobbing"` (score 5, Approve) and then with `"reason":"wardrobing"` (score 45, Manual Review). Also try a missing reason.

**Screenshots:** the two replies side by side.

**Suggested fix:**
1. Refuse an unknown reason (HTTP 400), listing the allowed values (see API-15).
2. Let each shop map its own words to the allowed ones (the batch route already has `reasonAliases`), and use it on every route.
3. Treat "reason unknown" as a mild risk signal, not as "no risk".
4. Add a test for typos, capital letters and spaces.

Estimated effort: about 3 to 4 hours.

---

#### SCORE-11: There is no ceiling on instant refunds for high-value returns

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed (engine run) | Fraud scoring |

**Where:** the scoring rules (high-value signal), any route.

**What is wrong:** a high value adds only **20 points** (above the $500 limit), and the review line is 35. So a clean customer's return of any size is **approved with an instant refund**. A $99,999,999 return from a clean customer scored **25, Approve, release instant**. There is no amount above which the system asks for a person to look.

**Why it matters:** a single wrong or fake high-value return can be paid out automatically. Most shops want a person to review very large refunds whatever the score.

**How to test:** in the **Live Simulator**, set one item price to 99999999 for a clean customer and a normal reason. The result is score 25 and Approve (release instant).

**Screenshot:** the Live Simulator result for the large amount.

**Suggested fix:** add a rule "always review above amount X" (set per shop), separate from the score. Ask the client for the amount.

Estimated effort: about 2 hours. **Needs a client answer** (see section 4).

---

#### SCORE-12: Alerts go to placeholder addresses and a single customer is labelled "Organized Fraud Ring"

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Confirmed (on screen) | Fraud scoring, Emails |

**Where:** **Review Queue**, the detail panel of a denied return (**T-003**), under **Escalation Reason Code** and **Abuse Alerts Routed**.

**What is wrong:**
1. The alert routing shows addresses such as `cs-escalations@company.com`, `returns-support@company.com`, `fraud-ops@company.com` and `siu-investigations@company.com`. The email reports use the same kind of `@company.com` placeholders. These are example addresses from the code (`emailReportGenerator.ts` and the default routing), not the client's.
2. T-003 is one customer with two prior fraud flags, and the panel says **ESC-303 "Organized Fraud Ring Escalation"**. The code (`agent.ts`) gives ESC-303 whenever the customer has a fraud history, with or without any ring.

**Why it matters:**
1. If emails are ever switched on with these defaults, alerts go to addresses the client does not own.
2. The label is stronger than the facts. An analyst, or a customer reading a decision, may be told that someone is part of a ring when there is only a prior flag.

**How to test:** open **Review Queue**, select **T-003** (a denied return with 2 prior flags), and read **Escalation Reason Code** and **Abuse Alerts Routed**.

**Screenshot:** the detail panel for T-003.

**Suggested fix:** make the alert addresses a setting that must be filled in (no defaults), and rename or split the reason: "Repeat fraud history" for one customer, "Organized fraud ring" only when linked accounts are found.

Estimated effort: about 2 hours.

---

#### AI-03: The "machine learning" score is a hand-set formula, not a trained model

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Found in code (and seen on screen) | Fraud scoring, AI features |

**Where:** **Review Queue**, detail panel, section **Machine Learning Features (12)**, which shows "ml-gc-risk-v1.0, p=2.7%".

**What is wrong:** `engine/mlFeatures.ts` builds the score from a formula with weights typed in the code (for example 1.5, 2.1 and -1.4), then passes it through a logistic curve to give a "probability". There is no training data and no model file that I found. The panel presents it as a machine-learning model with a fraud probability. It looks only at gift-card and employee-override signals. On return X-003 it shows **2.7 out of 100** while the main score is **45 (Manual Review)**, so two risk numbers disagree on the same panel.

**Why it matters:** the client could believe the product uses a trained model. An analyst could be confused by two different scores for the same return. It is also a point to be clear about with the client and their customers.

**How to test:** open **Review Queue**, select any return, scroll to **Machine Learning Features** and compare its score with the main score at the top.

**Screenshot:** the panel showing p=2.7% beside a main score of 45.

**Suggested fix:** call it what it is ("rule-based risk estimate"), or replace it with a real trained model; keep one score per decision, or explain why there are two.

Estimated effort: about 1 hour to rename, much more to train a real model.

---

### 3.6 AI features

**What this module covers:** the parts of the product that call Google Gemini: voice-note transcription in the **Add Investigation Note** dialog (the **Record** mode) and Evidence Studio images. The **Live** mode is the browser's own dictation and does not use Gemini.

#### AI-04: Voice recording (Record) always fails: the Gemini connection uses the wrong API version and the real error is hidden

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Confirmed | AI features, Review Queue, Code & deployment |

**Where:** **Review Queue**, select a return, **Add Note**, switch to **Record**, click **Dictate Finding**, speak, click **Stop Dictating**. Code: `server.ts` around line 388 (`createGeminiClient`) and around line 1936 (the error handling of `/api/notes/transcribe`).

**What is wrong:**
1. The app creates its Gemini connection without naming an API version. The installed library (`@google/genai` 3.9.0) then uses version `v1`. The model the app asks for, `gemini-3.5-transcribe`, exists only on `v1beta`, so Google answers "404 model not found".
2. The server catches that error and shows only "Unable to transcribe audio recording. Please try again or use Live dictation." (HTTP 502). The real reason is not logged or shown, so nobody can tell what went wrong. The same handler also treats any error text that contains "429" as "quota exceeded", which can send the tester in the wrong direction.

**Why it matters:** the Record mode cannot work for anyone who adds a Gemini key, however valid the key is. Only the typed note and Live dictation work. Because the error is hidden, the failure looks like a key or quota problem and costs hours to trace. Evidence Studio uses the same connection setting, so it is likely affected too (to be tested).

**How to test:**
1. Put a valid Gemini key in `.env` as `GEMINI_API_KEY` and restart the server.
2. Open `http://localhost:3000`, sign in as admin, add a return to the queue (Live Simulator, **Add to queue**).
3. Open **Review Queue**, select the return, click **Add Note**, switch to **Record**, click **Dictate Finding**, say "this is a test", click **Stop Dictating**.
4. The dialog shows the red message "Unable to transcribe audio recording..." and the browser console shows `POST /api/notes/transcribe 502 (Bad Gateway)`.
5. Proof of the cause: with `apiVersion: 'v1beta'` added to the connection (one line, `server.ts`), the same steps put the spoken words into the note box, and the AI Studio **Rate Limit** page shows the request count rise.

**Screenshots:** the Add Note dialog with the red message, and the console line `502 (Bad Gateway)`. After the one-line test change: the note box filled with the transcript.

**Suggested fix:**
1. Set the API version on the Gemini connection (`apiVersion: 'v1beta'`), or move to a model and library version that agree.
2. Log the real Google error on the server, and return a clear message to the screen (for example "Gemini model not found" or "Gemini quota exceeded") so the cause is visible.
3. Add a test that sends a short audio clip and expects a transcript.

Test change used during the audit: the one line was added in `server.ts` only to continue testing, and must be reverted before the code is shared (`git checkout server.ts`).

Estimated effort: about 2 hours, including the check of Evidence Studio and the test.

---

### 3.7 Security, code and documentation review (done from the code)

**What this module covers:** checks that did not need the running app: dependency scan, secrets scan, dangerous-HTML scan, the database rules (`firestore.rules`), the sign-in and session code, the webhook and CSV code, the API documentation and the scoring speed. Nothing here was changed in the client's code. The ones marked "Found in code" can be confirmed with the steps given.

**Checked and fine (no issue to fix):**
- **Dependencies:** `npm audit` reports 0 known vulnerabilities (0 low, 0 moderate, 0 high, 0 critical).
- **Secrets in the code:** no private keys, shop keys or Gemini keys are stored in the files. The Firebase web key in `firebase-applet-config.json` is the public kind that every Firebase web app carries. `.env` is ignored by git, and `.env.example` is the only env file saved.
- **Scripts hidden in text (cross-site scripting):** the screens never use `dangerouslySetInnerHTML`, `innerHTML` or `eval`, so notes, reasons and shop names are shown as plain text by React.
- **Deny-email webhooks:** the address must be HTTPS, may not have a password in it, and may not point at local or private addresses. The server re-checks the address and its DNS right before sending, which stops requests to internal systems (SSRF and DNS rebinding).
- **QR sign-in:** it uses a one-time poll secret, a confirm code and a 3-minute life. Approving needs a signed-in, MFA-verified person and is rate limited. We did not find a flaw by reading it. It still needs a live test.
- **Scoring speed:** the scoring engine alone handled 500 returns in 0.09 seconds and 20,000 in 2 seconds (about 0.1 ms each). Speed is not a problem for the engine. A live test over the network is still needed for the server limits.

#### API-16: Sign-out does not last, and sessions depend on a secret that is created fresh at every start

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Found in code | Authentication & codes, Code & deployment, Data storage |

**Where:** `src/server/rbacAuth.ts` (the session signing secret near line 154, the signed-out list `revokedTokenIds`, and `revokeBearerToken` near line 1718), and `server.ts` (`/api/auth/logout`, line 1642).

**What is wrong:**
1. The secret that signs every session comes from the setting `AUTH_SESSION_SECRET`. That setting is optional. If it is empty, the server makes a new random secret each time it starts.
2. When someone signs out, their session ID is added to a list kept only in server memory. The session itself is a signed token that stays valid for 8 hours.
3. There is no way for the admin to end another person's session or to "sign out everywhere".

**Why it matters:**
- With no secret set (the default), every restart signs everybody out. Two copies of the server behind a load balancer would reject each other's sessions, so the product cannot run on more than one server.
- With a secret set, a restart forgets the sign-out list. A token that was signed out can work again for up to 8 hours. Someone who copied a session token keeps access after the person signs out.
- If a staff member leaves or a laptop is lost, there is no way to cut off their open session.

**How to test:**
1. Check `.env.example`: `AUTH_SESSION_SECRET` is not listed as required.
2. Optional live test (about 5 minutes): set `AUTH_SESSION_SECRET=any-long-test-string-1234` in `.env` and restart. Sign in as admin, open the browser console and copy the session token from the local storage. Sign out. Restart the server. Send `curl -s localhost:3000/api/auth/me -H "Authorization: Bearer <token>"`. If the answer is the admin's details, the signed-out token works again.

**Screenshot:** the `/api/auth/me` answer after the restart.

**Suggested fix:**
1. Make `AUTH_SESSION_SECRET` required: the server refuses to start without it.
2. Save signed-out session IDs, and a "sessions valid since" time per user, in the database. Add an admin action "sign this user out".
3. Shorten the session life (for example 1 hour with a refresh).
4. Add a test: sign out, restart, the old token is refused.

Estimated effort: about 6 hours (4 hours of code and 2 hours for the tests, depending on the database choice in DATA-01).

---

#### DATA-02: Any active user can write false entries into the security audit trail in the database

| Severity | Status | Related to |
| --- | --- | --- |
| Medium | Found in rules | Authentication & codes, Data storage, Roles |

**Where:** `firestore.rules`, the `rbacAudit` section, and `src/firebase.ts` near line 566 (the browser writes the entry itself).

**What is wrong:** the database rules let any signed-in, verified, active user create a security audit entry. The rule checks that the actor fields match the person's own profile, but it does not require the admin role, and the action, the target and the summary text can be anything allowed by the list (for example `queue_override` or `policy_updated`). The entries are written by the browser, not by the server, so the server cannot vouch that the action really happened.

**Why it matters:** the audit trail is meant to show who changed what. A merchant user, or anyone whose browser is controlled by an attacker, can add an entry such as "queue_override on R0021" that never took place. A record that can be forged is of little use in a dispute or a compliance check.

**How to test:** read the `match /rbacAudit/{eventId}` block in `firestore.rules`. The `create` rule has no `isAdmin()` check. To prove it live you need the Firebase test project (`audit-data` has the rules and seed scripts): sign in as a merchant user and write an `rbacAudit` document from the browser console.

**Screenshot:** the rule block, and the new entry visible to the admin.

**Suggested fix:**
1. Let only the server write audit entries (with the admin SDK), and remove client `create` from the rule.
2. Write the entry in the same step as the action it records.
3. Add a rules test: a non-admin cannot create an audit entry.

Estimated effort: about 4 hours.

---

#### DEPLOY-03: The admin's email address is typed into three different files

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Found in code | Code & deployment, Admin |

**Where:** `firestore.rules` (line 40), `src/server/rbacAuth.ts` (the `BOOTSTRAPPED_ADMIN_EMAIL` setting, line 125) and `src/components/AuthGateView.tsx` (`MERCHANT_VERIFICATION_EMAIL`, line 32). The client's copy has one address in all three, plus comments in two more files.

**What is wrong:** who the admin is has no single setting. The server, the database rules and the sign-in screen each hold their own copy.

**Why it matters:** changing the admin (a new person, a new address, or a second admin if the client changes their mind) means editing code in three places and publishing new database rules. If one copy is missed, the admin signs in on the server but the database refuses them, or the other way round. This is also a poor fit for the client's wish for a single admin: it is single because of a typed-in address.

**How to test:** open the three files and search for the admin email.

**Screenshot:** the three lines.

**Suggested fix:** one setting (for example `ADMIN_EMAIL`) read by the server and the screen; database rules read an admin list from an `admins` document, which the rules already support.

Estimated effort: about 2 hours.

---

#### API-17: The API documentation lists only 22 of the 26 routes, and one entry is not a route

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Confirmed | Returns, Code & deployment |

**Where:** `GET /api/v1/openapi.json`, built in `src/server/openapi.ts`.

**What is wrong:** compared with the real routes in `server.ts`, the documentation is missing five: `/alerts/abuse-routing/alerts`, `/alerts/abuse-routing/alerts/{id}`, `/alerts/deliveries`, `/alerts/webhooks/{id}` and `/sandbox-rules`. It also contains an entry `/json` that has no route behind it.

**Why it matters:** the shops' developers connect their returns apps from this document. Missing routes and a false one cost them time and cause support questions.

**How to test:** open `http://localhost:3000/api/v1/openapi.json` and compare the paths with the routes listed in `server.ts` (the comparison script is a few lines).

**Screenshot:** the list of paths in the document next to the route list.

**Suggested fix:** build the document from the routes themselves, or add a test that fails when a route is not in the document.

Estimated effort: about 2 hours.

---

#### UX-03: Some CSV downloads do not protect against spreadsheet formulas, and the Batch CSV can shift columns

| Severity | Status | Related to |
| --- | --- | --- |
| Low | Found in code | Usability, Returns |

**Where:** **Batch** screen, **Download CSV** (`BatchView.tsx` near line 104), and **Analytics**, **Export CSV** (`buildInteractionEventsCsv` in `useInteractionAnalytics.ts`).

**What is wrong:** the Review Queue and Audit Logs exports use a safe helper (`escapeCsvCell`) that puts a quote in front of text starting with `=`, `+`, `-` or `@`. The Batch and Analytics exports do not. In the Batch export, `request_id` and the other values are written as they are, so a request ID containing a comma moves every later value one column to the right. In both, a value that begins with `=` would be run as a formula when the file is opened in Excel.

**Why it matters:** the request ID comes from the shop's system and search labels come from the user. A bad value could run a formula in the analyst's spreadsheet (for example, one that sends data to a web address) or give wrong numbers in a report.

**How to test:**
1. Open **Batch**. Edit one `request_id` in a copy of the sample JSON so it reads `=1+1,x`, and load it with **Upload JSON File** (the results appear below once it is loaded).
2. Click **Download CSV** and open the file in a spreadsheet. The id appears as a formula result and the columns are shifted.

**Screenshot:** the CSV opened in the spreadsheet.

**Suggested fix:** use the same `escapeCsvCell` for all CSV exports and add a test with `=`, `+`, `-`, `@`, commas and quotes.

Estimated effort: about 1 hour.

---

## 4. Still to test, and what we need from the client

- Questions for the client about the new issues are listed here as they come up.
- **API-16:** how long should a session last, and should the admin be able to end a person's session? Which hosting set-up will be used (one server or several)?
- **DEPLOY-03:** is one admin address still the plan, or should the admin list be editable by the admin?
- **AI-04:** do they want the Record (Gemini) mode at all, or is the browser's Live dictation enough? If they keep Record, who may use it, and what monthly spending limit should the Gemini key have?
- **API-12:** should the admin be allowed to file a return for a suspended shop (for example, to record one that arrived before the suspension)? By default we would refuse it.
- **SCORE-11:** above what amount (per shop) must a person review a return, whatever its score?
- **SCORE-10:** which reasons do the shops use? We should map each shop's wording to the allowed reasons.
- **SCORE-12:** which addresses should alerts and email reports be sent to?
- **Auto-deny rule:** return R0021 in the client's sample is denied at 50 points, below the deny line of 65, because `serial_returner_abuse` is an automatic-deny signal. Is that intended?
- **QUEUE-06:** may a shop's own staff ever see the Audit Logs? If so, the scope must be enforced on the server and not only on the screen.
- **SHOP-11:** are there returns that arrive with no shop ID in the client's real set-up (for example from a store or point-of-sale system), and should they be rejected or held as "Unassigned"?
- **API-13:** is the Batch screen meant for real work or only as a demo? If for real work, it must save to the server for a shop.
- **SHOP-10:** is the shop's return count used for anything else, such as billing, plan limits or reports sent to the shop? If so, the wrong count has a cost.
- **QUEUE-05:** should the audit log be kept for a set time (for example 1 year, or longer if the client has a legal rule)? This decides how the log is stored.
