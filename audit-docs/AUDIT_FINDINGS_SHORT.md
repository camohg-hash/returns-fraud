# Returns Fraud Agent: audit findings (short version)

This is the short version of the two findings documents. Related issues are grouped into blocks of 3 to 5, with one line per issue. The full documents (`AUDIT_FINDINGS` and `AUDIT_FINDINGS_PART2`) keep the test steps, screenshots and detail for every issue, and use the same issue IDs.

---

## 1. At a glance

**76 issues** in **21 blocks**: 5 Critical, 20 High, 36 Medium, 14 Low, 1 Info. One extra item, SHOP-06b (take payment with Stripe), is optional.

**Status:** *Confirmed* means we made it happen on the running app. *In code* means we read it in the code and the steps in the full document show how to confirm it.

**Hours** are first-pass estimates (8 hours = 1 day), not a quote.

| # | Block | Issues | Hours |
| --- | --- | --- | --- |
| 1 | Sign-in security | 3 | 16 |
| 2 | Account set-up and recovery | 4 | 30 |
| 3 | Users who cannot get in, and do not know why | 3 | 16 |
| 4 | Roles do not work as described | 3 | 34 |
| 5 | Who can see which user or shop | 4 | 31 |
| 6 | API open doors | 4 | 10 |
| 7 | API abuse and missing protection | 3 | 8 |
| 8 | API hardening | 3 | 5 |
| 9 | Shop keys | 3 | 19 |
| 10 | Bad data is accepted | 4 | 24 |
| 11 | Returns filed under the wrong shop | 4 | 19 |
| 12 | Fraud rules that can be bypassed | 4 | 11 |
| 13 | The same record twice | 3 | 14 |
| 14 | What the scores and alerts mean | 4 | 17 |
| 15 | Review Queue decisions are not saved | 4 | 38 |
| 16 | Screens that show wrong or mixed numbers | 4 | 19 |
| 17 | Creating and editing shops | 4 | 44 |
| 18 | Plans and limits | 5 | 90 |
| 19 | Rule settings and history | 3 | 34 |
| 20 | Features that are not real or cannot be tested | 4 | 36 |
| 21 | Foundations: storage, tests, monitoring, hosting | 4 | 156 |
| | **Total** | **77** | **671** |

Of the 671 hours, **60** are optional (SHOP-06b) and **16** need information from the client (SCORE-02, SCORE-11, AI-01), so about **595 core hours (about 74 days)**.

---

## 2. Findings in blocks

### Block 1: Sign-in security

Anyone can guess their way in, and passwords are weakly protected.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **AUTH-02** The admin verification code can be guessed without limit | High | Confirmed | One shared admin code lets anyone create a staff account with no approval. Wrong guesses are limited per user ID, so a new ID per guess avoids the limit (40 wrong guesses, never blocked). | Remove the shared code; invite staff with one-time invitations; limit attempts per code and alert on repeats | 6 |
| **AUTH-03** No account lockout after many wrong passwords | Medium | Confirmed | After 30 wrong passwords an account pauses for 1 minute, then allows 30 more (about 43,000 guesses a day). No lockout, no alert. | Lock after a set number of failures, with a timed unlock; count attempts per IP too; alert the admin | 4 |
| **AUTH-07** Weak password rules, and the authenticator secret is stored as plain text | Medium | In code | Passwords need only 8 to 128 characters, with no common-password check. The authenticator secret is stored as plain text. | Require 12+ characters and check against leaked-password lists; encrypt the authenticator secret, raise hashing cost, always use https | 6 |

### Block 2: Account set-up and recovery

Creating accounts, resetting passwords and telling the admin about new users all need work.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **AUTH-04** No "forgot password" or password reset | Medium | In code | There is no 'Forgot password' link and no admin password reset. | Add forgot-password and admin reset using a one-time email link; store an email on every account; choose an email service (Postmark recommended) | 16 |
| **AUTH-05** The User ID field rejects email addresses | Low | Confirmed | The User ID field rejects email addresses, which browsers often fill in and which the admin and Google accounts use. | Accept an email in the field, or sign in by email; show the allowed characters | 2 |
| **AUTH-06** New users get no status, and the admin gets no alert | Low | In code | A new user sees 'Verification Required' with no progress, and the admin is never told someone is waiting. | Show a 'pending' status to the user; notify the admin in the app (and by email once sending exists) | 4 |
| **AUTH-08** Admin-created accounts: the admin chooses the password, there is no invitation and no forced change | Low | In code | Admin-created accounts: the admin chooses the password, there is no invitation or forced change, and no email is stored. | Admin enters an email and role; the system sends a one-time invitation; user sets their own password; force a change at first sign-in | 8 |

### Block 3: Users who cannot get in, and do not know why

Approved users are blocked, Google sign-in breaks on new addresses, and error messages are out of sight.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **AUTH-09** Verified password accounts are shown "Verification Required" and can never enter the app | Critical | Confirmed | A password account that is approved, verified and active is still stopped at 'Verification Required' and can never enter the app. | Admit any account the server says is verified and active; show that screen only when really pending, with a clear message; test sign-in for each role | 4 |
| **DEPLOY-02** Google sign-in breaks on every new web address | Low | Confirmed | Google sign-in works only from addresses listed in Firebase. Any other address shows 'auth/unauthorized-domain'. | Add every real address (including the live domain) to Authorized domains; add it to the release steps; show a clearer message | 2 |
| **UX-01** Error and success messages appear at the top of the page, out of sight of the form | Medium | In code | Form errors appear at the top of the page, but the Create button is lower in a long form, so the user sees nothing change. The green message disappears after 5 seconds. | Show success and errors as a pop-up (toast) in a fixed corner; errors stay until closed or fixed; also show the message next to the field, focus the first wrong field, mark it as an alert; use one shared component | 10 |

### Block 4: Roles do not work as described

The roles look complete on paper, but only the admin can do anything, and permissions cannot be changed.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **ROLE-01** Fraud Analysts, Store Managers and Support Agents cannot do any work | Critical | Confirmed | Roles say analysts and managers can override, add notes, create shops and edit rules, but the server refuses all of it except for the single admin. | Use each role's permissions on the server and screens, not 'admin only'; test each role; keep admin-only only where the client wants it | 12 |
| **ROLE-04** No read-only Auditor role, and the audit history can be cleared | Medium | In code | There is no read-only Auditor role (the brief asks for one), and the audit history can be cleared from the Audit Logs screen. | Add a read-only Auditor role; stop the history being cleared, or require approval and log it | 6 |
| **ROLE-07** The permission matrix is display only and cannot be edited for any role | Medium | In code | The permission matrix is display only. Role permissions are a fixed list in the code (rbac.ts) and cannot be edited. | Store permissions in the database; the admin edits them with checkboxes; log each change; lock a few permissions (e.g. the admin approving users) | 16 |

### Block 5: Who can see which user or shop

Users are not linked to shops, so people can see data that is not theirs.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **ROLE-02** Every signed-in user can see all users and their emails | High | Confirmed | Any signed-in user, even the basic Merchant User, can download all users with their roles and emails. | Only the admin sees the user list; others see their own profile; hide emails unless needed | 3 |
| **ROLE-03** Two separate user lists that can disagree | Medium | In code | Users and roles are stored in two places (server memory and Firestore) that can disagree; a role change in one is not copied to the other. | Keep users and roles in one place (the database from DATA-01) and remove the second copy | 6 |
| **ROLE-05** A merchant user is not linked to any shop, so may see every shop | High | Confirmed | A merchant user is not linked to any shop. If nothing matches, the user sees all shops (confirmed on screen). | Admin picks the shop from a dropdown when approving a merchant user; the shop ID is saved on the account; filter every screen and API call by that ID on the server; no shop assigned = sees nothing | 16 |
| **ROLE-06** The store ID on an account is never checked, so anyone can claim any shop | High | In code | The Store ID typed on an account is saved as typed. The server does not check that the shop exists or that the person may belong to it. | Replace the text field with a dropdown of real shops; reject unknown or empty IDs for merchant users; only the admin sets the link; remove the name and domain guessing | 6 |

### Block 6: API open doors

Several API pages answer without a sign-in and give away data or let anyone add returns.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-01** Anyone can read all return decisions without signing in | Critical | Confirmed | The API console uses the master key and does not check sign-in for reads, so anyone can read all return decisions. | Require sign-in for the console, even for reads, and use the caller's own permissions | 3 |
| **API-02** Anyone can add returns to the Review Queue without signing in | High | Confirmed | Through the same console, anyone can submit returns without signing in. They are saved and appear in the Review Queue. | Require sign-in and permission to submit; keep console test returns separate from real shop data | 3 |
| **API-08** The program's code and settings files can be downloaded from the website | Critical | Confirmed | The program's source code, sign-in and security code, database rules and settings can be downloaded from the website. Only .env is blocked. | Serve only the built website files; block source, rules and settings files | 2 |
| **API-11** The list of shops is open to anyone without signing in | Medium | Confirmed | The shop list is open without sign-in. It returned every shop's name, ID, domain, plan and key prefix. | Require sign-in; the admin sees all, a merchant user only their shop; show the key prefix to the admin only | 2 |

### Block 7: API abuse and missing protection

Limits can be skipped, and the master key can change rules and delete history.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-03** The rate limit can be skipped by faking one header | High | Confirmed | The 150-requests-a-minute limit trusts a header the caller writes (X-Forwarded-For), so changing it skips the limit. | Identify callers by the real connection address; trust proxy headers only from a known proxy; add a per-key limit | 2 |
| **API-04** The main API key can change the fraud rules and delete history, and nothing records it | High | Confirmed | The master key (meant for sending returns) can also change the fraud thresholds and delete the decision and event history, with no admin sign-in, no 6-digit code and no record. | Limit the master key to scoring; require admin sign-in and the code for rule changes and deletes; log each one | 4 |
| **API-09** Protection switches off if a secret setting is missing | High | In code | The master API key and webhook secret are 'optional'. If left empty the server still starts and accepts every request unchecked. | Refuse to start without them; document the required settings and add a start-up check | 2 |

### Block 8: API hardening

Missing standard protections and too much information shown publicly.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-06** Missing browser security headers | Low | Confirmed | No standard security headers (nothing stops another site framing this app), and the server announces 'Express'. | Add the standard headers and hide the banner | 2 |
| **API-07** The development server is open to the whole network | Low | In code | The dev server accepts connections from any device on the same Wi-Fi. With API-01, anyone on that network could read the data. | Start it on the laptop's own address only; open it to the network only when switched on | 1 |
| **API-10** The public status page reveals the fraud thresholds and limits | Medium | Confirmed | The public health page (no sign-in) shows the review and deny thresholds (35 and 65), rate limits and 36 internal endpoints. | Show only 'ok' publicly; move the details to an admin-only page | 2 |

### Block 9: Shop keys

A shop's key is not limited to its shop, old keys keep working, and the Copy Key button can fail silently.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-05** A shop's own key can see and change other shops' data | High | In code | A shop's own key is not limited to its shop. With it you can read every shop's decisions, change rules for all shops and delete shared history. | Tie each shop key to its shop on the server and refuse anything outside it; apply the normal safety checks to shop keys | 6 |
| **SHOP-02** The Copy Key button says "Copied" even when the copy failed | Low | In code | Copy Key shows 'Copied' even when the copy failed, on the screen that shows the key only once. | Show 'Copied' only on success and 'Copy failed' otherwise; add a fallback; warn before Dismiss; offer Download as a file | 3 |
| **SHOP-04** Rotating a key leaves the old key working unless a hidden box is ticked | Medium | In code | Rotate makes a new key but, by default, does not switch off the old one (the 'Revoke existing keys' box is hidden and off). | Make Rotate replace the key by default; explain the options in plain words and confirm before a cut-off; add expiry and 'last used' to keys; log every rotation | 10 |

### Block 10: Bad data is accepted

Wrong, missing or impossible return data is approved without any error.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-15** Bad or impossible return data is accepted without any error | Medium | Confirmed | Only 4 things are checked. A return with date "banana", quantity -5 and a typo reason came back 200, score 5, Approve. | Validate dates, quantity, counts, reason and email; return clear errors (400) on every route | 8 |
| **SCORE-03** Misspelled or missing customer fields are treated as "safe" and approved | High | Confirmed | Misspelled or missing customer fields (e.g. priorFraudFlags) are ignored, so a customer with 5 past flags is treated as clean and approved. | Reject or review returns with missing or unknown fields; accept only the documented names and list unknown fields in the reply | 6 |
| **SCORE-04** Impossible data is accepted and approved | Medium | Confirmed | Impossible data is accepted and approved: date 'not-a-date', return before order, year 2099, quantity -5, price $0, account in 2030, 50 returns on 2 orders. | Validate dates, quantities, prices and ages; refuse or review impossible data; test the 7 cases | 6 |
| **SCORE-10** A mistyped or missing return reason is scored as harmless | Medium | Confirmed | Reasons are matched exactly. "wardrobbing" scores 5 (Approve) while "wardrobing" scores 45 (Manual Review). | Refuse unknown reasons and let each shop map its own words; treat an unknown reason as a mild risk | 4 |

### Block 11: Returns filed under the wrong shop

Returns can end up under no shop, a fake shop, an old demo shop, or be scored with the wrong rules.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **API-12** A return can be filed under a shop that does not exist | Medium | Confirmed | The shop ID typed in a return is only checked for format. A fake shop ID was accepted (200, scored, saved), and a return with no shop ID is saved under no shop. | Look up the shop and refuse unknown (404) or suspended (403) shops, as the header route already does; add tests | 3 |
| **API-14** The batch route ignores the shop and skips the input check | High | Confirmed | A batch sent with a shop key is filed under no shop, scored with the global rules and not counted for the shop. A negative price (-50) is accepted in a batch but refused on the single route. | Set the shop from the key on every batch item; use the shop's rules and run the same input check | 8 |
| **SHOP-11** A return with no shop is assigned to an old demo shop by guessing | Medium | Confirmed | Returns with no shop ID are filed under 4 hard-coded demo shops (by store ID or category) that no longer exist. | Show such returns as "Unassigned"; remove the demo shop IDs from the code | 4 |
| **SCORE-09** A shop's own rules are used on single returns only | Medium | In code | Batch and webhook calls use the global rules and ignore the shop's limits, so the same return can get a different decision on a different route. | One shared function that loads the shop and its rules for every route; test the same return on all routes | 4 |

### Block 12: Fraud rules that can be bypassed

Rules can be skipped by a return, by automation, or by the master key's missing limits.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **SCORE-01** Loyal long-time customers are auto-denied below the deny threshold | High | Confirmed | A hidden auto-enforcement rule denies returns outright from 35 points, skipping review (loyal customer R0021 scored 50 and was denied). | Make auto-deny respect the 65 deny line, or send to manual review; confirm with the client; re-test R0021 | 3 |
| **SCORE-06** Safety limits are not applied when the main API key is used | Medium | Confirmed | The sandbox limits (25 returns per batch, $25,000 per return) are skipped with the master key: a $30,000 return and a batch of 26 were accepted. | Apply the limits to the master key too, or change them on purpose; confirm the limits with the client | 2 |
| **SCORE-07** Automation can approve a review case without a person | Low | In code | Two automation rules can turn 'manual review' into 'approve' with no person looking; the original outcome is kept only in the decision details. | Never let automation approve a review case; keep the original outcome visible in the queue; test both rules | 3 |
| **SCORE-08** A return can carry its own rules and change the decision | High | Confirmed | A return can include a config with its own limits. Adding review 99 / deny 100 turned a 45-point Manual Review into Approve with an instant refund. | Ignore or refuse config on shop-key and general-key calls; use only the saved shop or platform rules | 3 |

### Block 13: The same record twice

Retried calls, replayed messages and page loads create duplicate records.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **SCORE-05** The same return can be recorded twice | Medium | Confirmed | The same return sent twice (e.g. a retried call) is recorded twice. Duplicates are prevented only if the shop adds the optional Idempotency-Key. | Refuse an existing request ID; make the idempotency key required | 3 |
| **HOOK-01** A signed webhook can be replayed | High | Confirmed | Signed webhook messages have no time stamp and the app does not remember what it received, so a captured message can be replayed. | Add a time stamp and reject old messages; remember message IDs and reject repeats; test a replay | 3 |
| **QUEUE-05** The audit log records the same return again on every page load | High | Confirmed | 3 returns sent once appear as 9 audit entries, and the number rises on every refresh. Denied, review, flagged value and the heatmap are all inflated. | Add an entry only if the return has none yet; build the log from the server record | 8 |

### Block 14: What the scores and alerts mean

Accuracy is unproven, large refunds are never reviewed, and the labels and 'ML' score can mislead.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **SCORE-02** Accuracy is measured on only 30 returns | Medium | Confirmed | Accuracy was measured on only 30 returns (all 14 frauds caught, 1 of 16 genuine wrongly flagged). Too few to trust. | Get 500+ labelled past returns from the client; measure accuracy, false alarms and misses; agree targets | 12 |
| **SCORE-11** No ceiling on instant refunds for high-value returns | Medium | Confirmed | High value adds only 20 points, so a clean customer's $99,999,999 return was approved with an instant refund. | Add an "always review above amount X" rule, set per shop; client to give the amount | 2 |
| **SCORE-12** Alerts go to placeholder addresses; one customer is labelled "Organized Fraud Ring" | Low | Confirmed | Alert routing and email reports use @company.com example addresses. A single customer with 2 prior flags gets ESC-303 "Organized Fraud Ring". | Make alert addresses a required setting; rename the reason for single customers | 2 |
| **AI-03** The "machine learning" score is a hand-set formula, not a trained model | Low | In code | The panel shows "ml-gc-risk-v1.0, p=2.7%" but it is a formula with typed-in weights. It also disagrees with the main score (2.7 vs 45). | Rename it "rule-based estimate" or replace it with a trained model | 1 |

### Block 15: Review Queue decisions are not saved

Overrides, notes and the queue itself live in the browser or in memory, not in a database.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **QUEUE-01** Override decisions are not saved | High | In code | Override decisions live only in that browser tab: not saved on the server, not shared, not sent to the shop's system, and lost on refresh. | Save overrides on the server with return, user and time; show them to others and send them back to the returns platform | 6 |
| **QUEUE-02** Only the latest 50 returns are shown, and only 250 are kept | Medium | In code | The queue loads only the newest 50 decisions. The server keeps only the newest 250 decisions and 250 events and silently deletes older ones. | Page through all decisions; keep them in the database with a clear retention rule | 4 |
| **QUEUE-03** Notes are kept in two places | Medium | In code | Analyst notes are stored in two places (server memory and Firebase) that are never reconciled; the memory copy is wiped on restart. | Keep notes in one store (the database); merge the copies and remove the other | 4 |
| **QUEUE-04** The Review Queue and dashboards are not connected to any database or to the server's decisions | Medium | In code | The Review Queue and dashboards read a list held only in the browser. It starts empty and fills only when returns are added by hand. | Make the server and database the single source of returns and decisions; keep one scoring engine, on the server; save overrides, flags and notes per return; filter by the user's shop; show a clear empty state | 24 |

### Block 16: Screens that show wrong or mixed numbers

Audit logs and shop counts are inflated or mixed across shops, and the Batch screen is browser-only.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **QUEUE-06** Audit Logs ignores the Merchant Scope and shows every shop's decisions | Medium | Confirmed | With scope set to shop1 (4 returns), Audit Logs showed 66 decisions, including the sample batch. The shop label is only a label. | Filter the log by the selected shop, browser and server side | 4 |
| **SHOP-10** The shop's return count adds the same returns twice | Medium | Confirmed | shop1 had 4 returns but its row said 8. The count adds the browser copies of the returns to the API-scored ones. | Count each return once, by its ID, from the server record | 4 |
| **API-13** The Batch screen scores in the browser only and mixes test data into the live queue | Medium | Confirmed | Nothing is saved or tied to a shop. Load into Queue mixes the sample returns with real ones, the message vanishes after 2.4 s, and only 25 of 30 returns get an audit entry. A refresh loses it all. | Add a shop picker and send to the real batch route; mark trial data as test and audit every return | 8 |
| **UX-02** The Copy Output button does nothing and shows no message | Low | Confirmed | Copy fails silently (the clipboard is blocked on non-secure addresses such as 0.0.0.0). The same code is used in 12 places. Download CSV works. | Show a message when copying fails and add a fallback; use one shared copy function | 3 |

### Block 17: Creating and editing shops

Shops vanish on restart, two forms add shops, checks are weak and most records cannot be edited.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **SHOP-01** Shops and their keys vanish when the server restarts | High | In code | Shops and keys are kept only in server memory. After any restart every shop disappears and every key stops working. | Save shops and keys (keys as hashes) in the database and load them at start-up (see DATA-01) | 6 |
| **SHOP-03** Two separate forms create a "merchant", and they are not connected | Medium | In code | Two forms look like 'add a merchant': Merchant Onboarding saves a name and scopes only (no shop, no key); Provision Merchant creates the real shop. The same company can exist twice with two IDs. | Keep one form (Provision Merchant) that creates shop, policy and key, and saves the scope on the shop; remove form 1 or make it a request; use one ID and one word everywhere | 8 |
| **SHOP-05** The shop form accepts invalid domains and duplicate names, and checks less on the screen than on the server | Medium | Confirmed | The shop form accepts invalid domains ('abc', '...', 'a..b') and duplicate names, the screen checks less than the server, and a wrong plan or region is silently replaced. | Proper domain check and clean-up; one shared rule on screen and server; errors next to the field (UX-01); refuse duplicate names and a wrong plan or region with a clear error | 6 |
| **FUNC-01** Most records cannot be edited or deleted | Medium | In code | Most screens only create records. Account details, shop name and domain, notes and passwords cannot be edited, and users and shops cannot be deleted. | Edit-account screen and reset-password action for the admin; deactivate (default) and Delete (test data only, with confirmation); edit shop details keeping the shop ID | 24 |

### Block 18: Plans and limits

Plans are not billed, a batch counts as one request, and the burst test and plan changes affect real allowances.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **SHOP-06** Plans are not billed, and plan changes are not recorded | Medium | In code | Plans are only usage limits: no payment, billing screen or invoice. Any admin or staff member can give a shop a bigger plan free, and plan changes are not recorded. | Take payment with Stripe Checkout (3 subscription products) and link the Stripe IDs to each shop (needs DATA-01); let Stripe drive the plan; handle failed payments; check Stripe webhook signatures | 16 |
| **SHOP-06b** Take payment for plans with Stripe (optional, client decision) | - | Optional | Optional, only if the client wants to sell plans. | Stripe subscriptions, Checkout and Customer Portal; Stripe webhooks set the plan; failed-payment handling (grace period, then downgrade or suspend); log every plan change | 60 |
| **SHOP-07** The plan limit counts calls, not returns, so a batch of 500 returns costs one request | High | In code | A plan limit counts calls, not returns: one token per request, so a batch of 500 returns costs 1. | Decide with the client: calls or returns; take one token per return; set a maximum batch size per plan; show returns used and a monthly total | 8 |
| **SHOP-08** The burst test uses up a shop's real allowance and adds fake returns to its real numbers | Medium | In code | The 'isolated' Burst Load Test uses the same functions as real traffic, so it uses the shop's real allowance and adds fake returns to its real numbers. | Run it on a separate copy of the limits and keep test traffic out of real statistics; add a reset counters action and a confirmation for live shops; log who ran it | 4 |
| **SHOP-09** Changing a plan gives the shop a fresh allowance of requests | Low | In code | Changing a plan also tops up the shop's current tokens, giving a fresh allowance (tenantManager.ts:513). | Keep current tokens on a plan change, only cap them at the new burst; apply the new rate from the next minute; log the change | 2 |

### Block 19: Rule settings and history

Rule conditions are fixed in the code, changes are not recorded and templates are stored in one browser.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **RULE-01** No history of who changed the rules | Medium | In code | There is no record of who changed the rules, when, or the old values. The only way back is 'reset to defaults', and changes are lost on restart. | Save each change (who, when, old, new); show the history on screen and store it in the database | 6 |
| **RULE-02** Saved rule templates exist only in one browser | Low | In code | Saved rule templates exist only in one browser. | Save templates on the server and share them between users | 4 |
| **RULE-03** Most rule conditions are fixed in the code and cannot be changed from the screen | Medium | In code | Weights and limits are editable per shop, but the conditions that make the 35 signs fire (e.g. 3 returns in 7 days, account under 7 days) are fixed in the code. The app only recommends actions; it never moves money. | Move the conditions, return window and fixed lists into per-shop settings, shown in plain words on the Rules screen; log changes; let the admin test in the simulator before saving; keep Reset to defaults | 24 |

### Block 20: Features that are not real or cannot be tested

Warehouse data is invented, email reports are never sent, and the AI features cannot be tested without a key.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **GHOST-01** Warehouse data on the Ghost Return Monitor is invented | High | In code | The app is not connected to any warehouse system. The 'warehouse stock updates' are made up by the browser every 15 seconds and shaped to produce alerts. | Connect the client's real system, or label the screen as demonstration data; stop the made-up updates | 16 |
| **REPORT-01** Scheduled email reports are never sent | Medium | In code | The Email Reports screen sets schedules and recipients, but the app cannot send email. It only previews, copies or downloads, and schedules are saved only in that browser. | Add an email service (see AUTH-04) and a server scheduler; send and log sent or failed; save schedules on the server | 12 |
| **AI-01** Gemini features cannot be tested without a key | Info | Confirmed | Gemini features cannot be tested without a key, so accuracy (e.g. invented words in transcriptions) is unknown. Both features are admin-only. | Get a Gemini key with a low spending limit; test voice and image editing; set cost limits | 2 |
| **AI-02** Reworded instructions get past the AI safety filter | Medium | Confirmed | Hidden-instruction text such as 'ignore all previous instructions' is caught only by a fixed word list; 5 of 6 reworded versions got through. | Strengthen the filter (e.g. a model-based check); add tests; treat flagged text as untrusted | 6 |

### Block 21: Foundations: storage, tests, monitoring, hosting

Everything is lost on restart, there are no tests or monitoring, and there is no cloud set-up.

| ID | Severity | Status | What is wrong | What to do | Hours |
| --- | --- | --- | --- | --- | --- |
| **DATA-01** Everything is lost when the server restarts | Critical | Confirmed | Almost everything lives only in server memory (accounts, sessions, authenticator secrets, decisions, events, shops, keys, notes, rule changes) and is lost on every restart. | Choose the database (Firestore, Cloud SQL or both; client decision) and move everything into it; encrypt authenticator secrets, store keys as hashes, keep the Express server | 100 |
| **CODE-01** No automated tests; very large files | Low | Confirmed | No automated tests; the server is about 4,300 lines in one file and the Review Queue screen about 4,600. | Add tests for scoring, sign-in, roles and the API; run them on every change; split the two big files | 24 |
| **CODE-02** No logging, monitoring or alerts | Medium | Confirmed | The server writes almost nothing to its log (2 lines in about 4,300) and has no error reporting, metrics or alerts. | Structured logging for sign-ins, errors and admin actions; error reporting, metrics and alerts | 8 |
| **DEPLOY-01** No cloud setup, release pipeline, backups or test environment | High | Confirmed | No Google Cloud packaging (no Dockerfile), no release pipeline, no test and live environments, no backup plan. Secrets come from a local file. | Dockerfile and Cloud Run; secrets in Secret Manager; test and live environments, a release pipeline, backups and a restore drill | 24 |

---

## 3. Questions for the client

1. Which database should hold the data: Firestore, Cloud SQL or both (DATA-01)?
2. Can we have 500 or more past returns labelled fraud or genuine, to measure accuracy (SCORE-02)?
3. Above what amount, per shop, must a person review a return whatever its score (SCORE-11)?
4. Should return R0021 in the sample set be denied at 50 points, below the deny line of 65 (SCORE-01)?
5. Which addresses should alerts and email reports go to (SCORE-12, REPORT-01)?
6. Is a plan limit counted in calls or in returns, and will plans be sold through Stripe (SHOP-06, SHOP-07)?
7. Which warehouse or returns system should be connected (GHOST-01)?
8. Can we have a Gemini key with a low spending limit to test the AI features (AI-01)?
