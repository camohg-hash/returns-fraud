# Returns Fraud Agent: audit issues and time to fix


## Summary

| Part | Issues | Hours to fix |
| --- | --- | --- |
| Part 1: Sign-in, roles, scoring, queue, shops, rules, data | 43 | 28 |
| Part 2: Returns flow, Audit Logs, shops and Batch screen | 15 | 12 |
| Part 3: AI features and security review | 6 | 3.5 |
| Part 4: Code health, editing, usability and API security | 15 | 14.5 |
| **Total** | **79** | **58** |

| Severity | Issues |
| --- | --- |
| Critical | 5 |
| High | 19 |
| Medium | 38 |
| Low | 16 |
| Optional | 1 |

Estimated total: **58 hours (about 7.2 working days, at 8 hours a day)**. These are first-pass estimates, not a quote.

## Part 1: Sign-in, roles, scoring, queue, shops, rules, data

| ID | Issue | Severity | Hours |
| --- | --- | --- | --- |
| AUTH-02 | The admin verification code can be guessed without limit | High | 0.5 |
| AUTH-03 | No account lockout after many wrong passwords | Medium | 0.5 |
| AUTH-04 | No "forgot password" or password reset | Medium | 0.5 |
| AUTH-05 | The User ID field rejects email addresses | Low | 0.5 |
| AUTH-06 | New users get no status, and the admin gets no alert | Low | 0.5 |
| AUTH-07 | Weak password rules; authenticator secret stored as plain text | Medium | 0.5 |
| AUTH-08 | Admin chooses the password; no invitation, no forced change | Low | 0.5 |
| AUTH-09 | Verified password accounts can never enter the app | Critical | 0.5 |
| ROLE-01 | Analysts, Store Managers and Support Agents cannot do any work | Critical | 0.5 |
| ROLE-02 | Every signed-in user can see all users and their emails | High | 0.5 |
| ROLE-03 | Two separate user lists that can disagree | Medium | 0.5 |
| ROLE-04 | No read-only Auditor role; audit history can be cleared | Medium | 0.5 |
| ROLE-05 | A merchant user is not linked to a shop, so may see every shop | High | 0.5 |
| ROLE-06 | The store ID on an account is never checked | High | 0.5 |
| ROLE-07 | The permission matrix is display only | Medium | 0.5 |
| SCORE-01 | Loyal customers are auto-denied below the deny threshold | High | 0.5 |
| SCORE-02 | Accuracy is measured on only 30 returns | Medium | 0.5 |
| SCORE-03 | Misspelled or missing customer fields are treated as safe | High | 0.5 |
| SCORE-04 | Impossible data is accepted and approved | Medium | 0.5 |
| SCORE-05 | The same return can be recorded twice | Medium | 0.5 |
| SCORE-06 | Safety limits are not applied with the main API key | Medium | 0.5 |
| SCORE-07 | Automation can approve a review case without a person | Low | 0.5 |
| QUEUE-01 | Override decisions are not saved | High | 0.5 |
| QUEUE-02 | Only the latest 50 returns shown, only 250 kept | Medium | 0.5 |
| QUEUE-03 | Notes are kept in two places | Medium | 0.5 |
| QUEUE-04 | Queue and dashboards not connected to any database | Medium | 0.5 |
| HOOK-01 | A signed webhook can be replayed | High | 0.5 |
| SHOP-01 | Shops and their keys vanish when the server restarts | High | 0.5 |
| SHOP-02 | Copy Key says "Copied" even when the copy failed | Low | 0.5 |
| SHOP-03 | Two separate forms create a "merchant" | Medium | 0.5 |
| SHOP-04 | Rotating a key leaves the old key working | Medium | 0.5 |
| SHOP-05 | Shop form accepts invalid domains and duplicate names | Medium | 0.5 |
| SHOP-06 | Plans are not billed; plan changes are not recorded | Medium | 0.5 |
| SHOP-06b | Take payment for plans with Stripe (optional, client decision) | Optional | 0.5 |
| SHOP-07 | Plan limit counts calls, not returns | High | 0.5 |
| SHOP-08 | Burst test uses a shop's real allowance and adds fake returns | Medium | 0.5 |
| SHOP-09 | Changing a plan gives the shop a fresh allowance | Low | 0.5 |
| GHOST-01 | Warehouse data on the Ghost Return Monitor is invented | High | 1 |
| RULE-01 | No history of who changed the rules | Medium | 0.5 |
| RULE-02 | Saved rule templates exist only in one browser | Low | 0.5 |
| RULE-03 | Most rule conditions are fixed in the code | Medium | 0.5 |
| REPORT-01 | Scheduled email reports are never sent | Medium | 2 |
| DATA-01 | Everything is lost when the server restarts | Critical | 5 |
| | **Subtotal** | | **28** |

## Part 2: Returns flow, Audit Logs, shops and Batch screen

| ID | Issue | Severity | Hours |
| --- | --- | --- | --- |
| API-12 | A return can be filed under a shop that does not exist | Medium | 1 |
| API-14 | The batch route ignores the shop and skips the input check | High | 0.5 |
| API-15 | Bad or impossible return data is accepted without any error | Medium | 1 |
| SCORE-08 | A return can carry its own rules and change the decision | High | 1 |
| SCORE-09 | A shop's own rules are used on single returns only | Medium | 0.5 |
| SCORE-10 | A mistyped or missing return reason is scored as harmless | Medium | 1 |
| SCORE-11 | No ceiling on instant refunds for high-value returns | Medium | 1 |
| SCORE-12 | Placeholder alert addresses; "Organized Fraud Ring" label | Low | 0.5 |
| AI-03 | The "machine learning" score is a hand-set formula | Low | 1 |
| QUEUE-05 | The audit log records the same return again on every page load | High | 0.5 |
| QUEUE-06 | Audit Logs ignores the Merchant Scope | Medium | 1 |
| SHOP-10 | The shop's return count adds the same returns twice | Medium | 0.5 |
| SHOP-11 | A return with no shop is assigned to an old demo shop | Medium | 1 |
| UX-02 | The Copy Output button does nothing and shows no message | Low | 0.5 |
| API-13 | Batch screen scores in the browser only and mixes in test data | Medium | 1 |
| | **Subtotal** | | **12** |

## Part 3: AI features and security review

| ID | Issue | Severity | Hours |
| --- | --- | --- | --- |
| AI-04 | Voice recording (Record) always fails: wrong Gemini API version | Medium | 0.5 |
| API-16 | Sign-out does not last; session secret created fresh at each start | Medium | 1 |
| DATA-02 | Any active user can write false entries into the audit trail | Medium | 0.5 |
| DEPLOY-03 | The admin's email is typed into three files | Low | 0.5 |
| API-17 | API documentation lists 22 of 26 routes and one false entry | Low | 0.5 |
| UX-03 | Batch and Analytics CSVs do not protect against formulas | Low | 0.5 |
| | **Subtotal** | | **3.5** |

## Part 4: Code health, editing, usability and API security

| ID | Issue | Severity | Hours |
| --- | --- | --- | --- |
| CODE-01 | No automated tests; very large files | Low | 2 |
| CODE-02 | No logging, monitoring or alerts | Medium | 3 |
| FUNC-01 | Most records cannot be edited or deleted | Medium | 2 |
| UX-01 | Error and success messages appear out of sight of the form | Medium | 2 |
| API-01 | Anyone can read all return decisions without signing in | Critical | 0.5 |
| API-02 | Anyone can add returns to the Review Queue without signing in | High | 0.5 |
| API-03 | The rate limit can be skipped by faking one header | High | 0.5 |
| API-04 | The main API key can change rules and delete history, unrecorded | High | 0.5 |
| API-05 | A shop's own key can see and change other shops' data | High | 0.5 |
| API-06 | Missing browser security headers | Low | 0.5 |
| API-07 | The development server is open to the whole network | Low | 0.5 |
| API-08 | Code and settings files can be downloaded from the website | Critical | 0.5 |
| API-09 | Protection switches off if a secret setting is missing | High | 0.5 |
| API-10 | The public status page reveals thresholds and limits | Medium | 0.5 |
| API-11 | The list of shops is open to anyone without signing in | Medium | 0.5 |
| | **Subtotal** | | **14.5** |

Notes: SHOP-06b (Stripe payments) is optional and depends on the client. SCORE-02 and SCORE-11 need information from the client. Returns arrive from third-party apps, so no manual return form is included.
