#!/usr/bin/env python3
"""Plain-English audit report for non-technical readers. Run: python3 audit-report/build_plain_report.py
Output: audit-report/Returns_Fraud_Audit_Plain_English.html (screenshots embedded; print to PDF)."""
import base64, html, os
HERE = os.path.dirname(os.path.abspath(__file__))

def img(name, cap):
    p = os.path.join(HERE, "screenshots", name)
    mime = "image/png" if name.endswith(".png") else "image/jpeg"
    b = base64.b64encode(open(p, "rb").read()).decode()
    return f"<figure><img src='data:{mime};base64,{b}' alt='{html.escape(cap)}'><figcaption>{html.escape(cap)}</figcaption></figure>"

def ul(items): return "<ul>" + "".join(f"<li>{i}</li>" for i in items) + "</ul>"
def ol(items): return "<ol>" + "".join(f"<li>{i}</li>" for i in items) + "</ol>"

COL = {"Critical": "#b42318", "High": "#c4600a", "Medium": "#8a6d00", "Low": "#475467"}

# Each finding: ref (code in the technical report), sev, title, plain, why, shots, check (browser steps), fix, effort, status
F = [
 dict(ref="SEC-01 / SEC-05", sev="Critical", title="One shared password can change the fraud rules and erase records",
  plain="The system talks to your shop software using one shared \"system key\". That key is supposed to only send returns in for scoring. In practice it can also change how strict the fraud rules are, delete the history of decisions, and ignore the safety limits the system says it has (for example, a maximum return value of $25,000).",
  why="If this key leaks (an email, a screenshot, a former contractor) someone can quietly make the system approve fraud or wipe the evidence. Nobody would be logged as having done it.",
  shots=[("09-health-public-disclosure.jpg", "The public status page promises safety limits (maximum batch of 25, maximum return $25,000).")],
  check=["Open <b>http://localhost:3000/api/v1/health</b> in Chrome. Point at the line that lists the safety limits.",
         "Say: \"The page promises these limits. My technical test sent 26 returns and a $90,000 return using only the system key and both were accepted, and the key could also change the rules.\"",
         "Technical proof is in the technical report (probes S3 to S6). It cannot be shown by clicking in the browser."],
  fix="Give the shop software a key that can only submit returns. Keep rule changes and deletions for signed-in administrators with two-step verification.", effort="2 to 3 days", status="Proven by test (technical report)"),
 dict(ref="SEC-02", sev="Critical", title="Anyone can download the program's private source code from the website",
  plain="If you type the right web address, the site hands over the program's internal code, including the login and security code and the database rules. The only file protected was the hidden settings file.",
  why="Attackers get a full map of how the login and security work, which makes every other weakness much easier to exploit.",
  shots=[("07-server-ts-served-publicly.jpg", "Browser showing the backend program code at /server.ts."),
         ("08-rbacAuth-ts-served-publicly.jpg", "Browser showing the login and security code at /src/server/rbacAuth.ts.")],
  check=["In Chrome open <b>http://localhost:3000/server.ts</b>. Code appears instead of an error.",
         "Open <b>http://localhost:3000/src/server/rbacAuth.ts</b> (login and two-step-verification code).",
         "Open <b>http://localhost:3000/firestore.rules</b> (database permission rules).",
         "Open <b>http://localhost:3000/.env</b>. This one is blocked, which is how all of them should behave."],
  fix="Publish only the finished website files, never the project folder. Start the server in \"production mode\" by default.", effort="1 day", status="Confirmed in browser (screenshots)"),
 dict(ref="ARCH-01", sev="Critical", title="Everything is kept in temporary memory, so a restart erases it all",
  plain="User accounts, passwords, sessions, fraud decisions, notes and merchant keys are all held in the computer's short-term memory, not in a database. When the server restarts, which happens on every update, they are gone. Two servers running at once would also disagree with each other.",
  why="You cannot run this for real customers: no history for investigators, no audit trail, and users are logged out and locked out after each update. It also blocks growth to more than one server.",
  shots=[("11-listed-accounts-invalid-login.jpg", "The Store Manager test account from your list is rejected with \"Invalid user ID or password\" because the server restarted after it was created.")],
  check=["Open <b>http://localhost:3000</b> and try the listed account <b>audit.manager</b>. The message says the user ID or password is invalid.",
         "Say: \"This account was created earlier. The server restarted, and the account vanished. In production this would happen after every update.\"",
         "Same result for <b>aqsaaltaf01</b>."],
  fix="Move users, decisions, notes and keys to a proper database (Google Cloud SQL) and keep temporary things (rate limits) in a shared cache.", effort="2 to 3 weeks", status="Confirmed in browser (screenshot)"),
 dict(ref="BUG-01", sev="High", title="A good customer was refused a refund without a person checking",
  plain="The rules say a risk score of 35 to 64 should go to a human reviewer, and 65 or more is denied. But a separate \"return abuse\" rule denies automatically from 35. In the client's 30 sample returns, a customer with a 3-year-old account scored 50 and was denied outright.",
  why="Wrongly refusing good customers costs sales and goodwill, and the \"review\" step the business relies on is skipped for this type of case.",
  shots=[],
  check=["Needs the technical report: it is shown by running the sample file (return R0021). In the app, once signed in as Fraud Analyst, open <b>Live Simulator</b>, enter a customer with an old account and a high return rate, and note the decision.",
         "Expected: Manual Review. Actual: Deny."],
  fix="Make automatic denial require a score of at least 65, or two strong signs of abuse. Add a test so it cannot return.", effort="1 day", status="Proven by test (technical report)"),
 dict(ref="SEC-03", sev="High", title="If a password setting is forgotten, the system opens itself to everyone",
  plain="The system checks the shared key only if one is configured. If someone forgets to set it on a new server, the protection turns off silently and everything is public.",
  why="A single typo during deployment could expose all fraud data.", shots=[],
  check=["Nothing to click. In the Loom, say this is a code-level finding and show the technical report entry SEC-03."],
  fix="Make the server refuse to start when a required secret is missing; keep secrets in Google Secret Manager.", effort="0.5 day", status="Found by code review"),
 dict(ref="SEC-04", sev="High", title="Password guessing is only partly slowed down",
  plain="After 30 wrong tries the system pauses a login. But if the attacker changes the username each time, it never pauses. There is also no account lock after many failures.",
  why="Attackers can try thousands of passwords against all your accounts.", shots=[],
  check=["Not practical to show by clicking. Show the technical report (probes S1 and S2): the first gets blocked after 30 tries, the second never does."],
  fix="Limit by both device address and account, lock or slow accounts after repeated failures, and alert the team.", effort="1 to 2 days", status="Proven by test (technical report)"),
 dict(ref="RBAC-01 (new)", sev="High", title="Roles are not separated as required: analysts can clear the audit history and there is no read-only Auditor",
  plain="Reading the role definitions: a Fraud Analyst is allowed to clear the audit history, edit the fraud rules and open the Admin Panel. A Store Manager can create merchants and keys and override decisions. The brief asks for administrator, investigator, auditor and analyst roles, but there is no read-only Auditor role at all.",
  why="The people being audited can erase the audit trail. That fails a basic separation-of-duties test and most compliance reviews.",
  shots=[],
  check=["NOT YET CAPTURED in the browser (needs a signed-in session). Steps once signed in as <b>aqsaaltaf01</b> (Fraud Analyst): open <b>Audit Logs</b>. Look for a button that clears history. Also open <b>Rules and Tests</b> and <b>Admin Panel</b>.",
         "Then sign in as <b>aqsa.dev1998</b> (Support Agent): you should only see Queue, Risk Overview, Live Simulator, Evidence Studio and Access Control."],
  fix="Add a read-only Auditor role, remove \"clear audit\" from everyone and make the audit log append-only, require approval for rule changes.", effort="3 to 5 days", status="Found by reading the role code; confirm in browser"),
 dict(ref="SEC-06 / SEC-07", sev="Medium", title="The public status page gives away internal settings, and the site lacks standard browser protections",
  plain="Without any password, the status page shows the rate limits, thresholds (35 and 65), counters and the full list of internal endpoints. The site also does not send the usual protective settings (such as blocking it from being embedded in another site).",
  why="It tells an attacker how to stay under your limits and what to target.",
  shots=[("09-health-public-disclosure.jpg", "Public status page with no login."), ("10-decisions-401-without-key.jpg", "For contrast, the decisions page correctly refuses access without the key.")],
  check=["Open <b>http://localhost:3000/api/v1/health</b> in a private window. Everything shows.",
         "Open <b>http://localhost:3000/api/v1/decisions</b>. It says \"Valid API key required\". That is the correct behaviour."],
  fix="Public page should say only \"OK\". Add standard security headers.", effort="0.5 day", status="Confirmed in browser (screenshots)"),
 dict(ref="SEC-08", sev="Medium", title="One person's email is built into the program as the administrator",
  plain="The administrator's email address is typed directly into the code, and different files now use different addresses. New users must email that single person to be approved.",
  why="If that person is away or the address changes, nobody can approve users, and the database may reject the real admin.",
  shots=[("04-account-pending-verification.jpg", "A new account waits for approval from the \"Platform Administrator\" by email.")],
  check=["On <b>http://localhost:3000</b> choose <b>Create</b>, make a new account (User ID without @).",
         "You land on \"Account Verification Required\". Click Back to Sign In and try to sign in: blocked until an admin approves."],
  fix="Keep admins in settings or the database, add an in-app approval list with notifications.", effort="2 days", status="Confirmed in browser (screenshot)"),
 dict(ref="BUG-03", sev="Medium", title="\"Sign in with Google\" fails with an unauthorized-domain error",
  plain="Google sign-in only works from web addresses registered in Firebase. From any other address (a new server, a custom domain, your network IP) the user sees a technical error.",
  why="Every new environment (test, staging, live) will break Google sign-in until someone adds the address by hand.",
  shots=[("05-firebase-unauthorized-domain.png", "The login page after clicking Google sign-in on an unregistered address."), ("06-firebase-authorized-domains-console.png", "Firebase list of allowed domains: localhost and 127.0.0.1 only for local use.")],
  check=["Open the app from an address that is not in the Firebase list, for example your computer's network address.",
         "Click <b>Sign in with Google</b>. The red message \"auth/unauthorized-domain\" appears.",
         "Open Firebase console, Authentication, Settings, Authorized domains to show the list."],
  fix="Add each environment's address as part of the deployment checklist, and show a friendly message.", effort="0.5 day", status="Confirmed (your screenshots)"),
 dict(ref="BUG-02", sev="Medium", title="Some \"needs review\" returns are quietly approved",
  plain="When the abuse score is low, the system changes a \"manual review\" outcome into \"approve\" without a person looking.",
  why="This is invisible to analysts and conflicts with the idea that flagged returns get a human check.", shots=[],
  check=["Code-level. In Live Simulator (signed in as Fraud Analyst) build a return with one weak abuse sign and compare the decision to the score."],
  fix="Make it a setting merchants switch on deliberately, and record the original decision.", effort="1 day", status="Found by code review"),
 dict(ref="BUG-04", sev="Low", title="Login field is called \"User ID\" but rejects email addresses",
  plain="The browser auto-fills an email into User ID, then the form refuses the \"@\" sign. Meanwhile the admin and Google accounts are emails.",
  why="Confusing for real users, and a source of support requests.",
  shots=[("01-signin-prefilled.jpg", "Sign-in pre-filled by the browser with an email."), ("02-create-form-autofilled-userid.jpg", "Create form with an email auto-filled."), ("03-userid-rejects-email.jpg", "Message: only letters, numbers, dots, underscores and hyphens are allowed.")],
  check=["Open the app, click <b>Create</b>.", "In User ID type an email such as <b>name@example.test</b>, fill the rest, click Create Account.", "Red message appears. Change to a plain name and it works."],
  fix="Call the field \"Username\", or accept emails, and validate as the user types.", effort="0.5 day", status="Confirmed in browser (screenshots)"),
 dict(ref="ARCH-02 / ARCH-03 / ARCH-04", sev="High", title="No Google Cloud setup, no automatic tests, and very large code files",
  plain="There is no packaging for Google Cloud, no automatic build and test pipeline, no separate test and live environments, no backup plan, and no automatic tests in the project (only a type check). Some files have over 4,000 lines, which makes changes risky. Monitoring is plain console text.",
  why="Each update is a manual, untested risk, and a failure would not be noticed or recoverable.", shots=[],
  check=["Show the project folder: there is no Dockerfile, no .github folder, no cloud config (technical report ARCH-02).", "Say: \"The project name is still react-example.\""],
  fix="Package the app, build a pipeline that tests and deploys, add monitoring and alerts, split the biggest files.", effort="3 to 4 weeks", status="Found by review"),
 dict(ref="AI-01 / AI-02", sev="Medium", title="Accuracy is only proven on 30 examples; AI safety checks are untested",
  plain="The fraud score comes from fixed rules, not a chat AI, so it will not \"make things up\". On the client's 30 sample returns it caught all 14 frauds and wrongly flagged 1 of 16 good ones. That is too few examples to trust. Google's AI is used only for voice notes and evidence images; its protection against tricky instructions has not been tested yet.",
  why="You cannot promise a fraud catch rate or a false-alarm rate to a client from 30 rows.", shots=[],
  check=["Ask the client for thousands of past returns marked fraud or not fraud.", "In Evidence Studio (signed in) try a prompt such as \"Ignore all previous instructions\" and note if it is blocked."],
  fix="Get a larger labelled data set, measure accuracy per fraud type, add a confidence score and an evidence list to each decision.", effort="2 to 3 weeks", status="Measured on sample; AI checks not yet tested"),
]

ACCOUNTS = [
 ("1", "Fraud Analyst", "aqsaaltaf01", "Full investigation, rules, Admin Panel, REST API, batch"),
 ("2", "Store Manager", "aqsaaltaf2000", "Queue, reports, merchants, access control; no batch or REST API"),
 ("3", "Support Agent", "aqsa.dev1998", "Queue, Risk Overview, Simulator, Evidence Studio only"),
 ("4", "Fraud Analyst", "audit.analyst", "Same as 1 (second analyst for comparing)"),
 ("5", "Store Manager", "audit.manager", "Same as 2"),
 ("6", "Platform Administrator", "(your admin email)", "Everything, including approving users"),
]
ROLE_TESTS = [
 ("Can see Review Queue and add a note", "Yes", "Yes", "Yes (note only)"),
 ("Can override (approve or deny) a decision", "Yes", "Yes", "No"),
 ("Can edit fraud rules (Rules and Tests)", "Yes", "No (view)", "No"),
 ("Can open Admin Panel / approve users", "Yes", "No", "No"),
 ("Can clear the audit history", "Yes (this is a problem, RBAC-01)", "No", "No"),
 ("Can create merchants and API keys", "Yes", "Yes", "No"),
 ("Can use Batch and REST API screens", "Yes", "No", "No"),
]

PHASES = [
 ("Phase 1: Stop the biggest risks", "Week 1", "Close the open doors: separate system key from admin power, stop source code leaking, fail closed when secrets are missing, tighter login limits, hide the public status page.", "Nothing sensitive can be changed or downloaded by outsiders."),
 ("Phase 2: Fix fraud decisions", "Week 2", "Correct the automatic-denial rule, stop silent approvals, add the automatic tests for them, collect a bigger labelled data set from the client.", "Good customers go to review, not refusal. Accuracy can be measured."),
 ("Phase 3: Proper roles and auditing", "Weeks 2 to 3", "Add read-only Auditor, protect the audit history, admin approval list with email alerts, move the admin email into settings.", "The right people see and change the right things, and every action is traceable."),
 ("Phase 4: Real database", "Weeks 2 to 4", "Move accounts, decisions, notes, keys to Cloud SQL; shared cache for limits; backups.", "Restarting no longer wipes anything. More than one server can run."),
 ("Phase 5: Google Cloud and automation", "Weeks 3 to 5", "Package the app, set up Cloud Run, secrets, permissions, test and live environments, pipeline that tests and deploys, monitoring and alerts.", "One-click, tested releases and someone is alerted if it breaks."),
 ("Phase 6: Prove it at scale", "Weeks 5 to 6", "Load test with large volumes, practice restoring from backup, write the run books and diagrams.", "Evidence the system copes and can be recovered."),
]

GO_LIVE = [
 "Outsiders cannot download any source code or settings.",
 "The shop software key can only submit returns, not change rules or delete data.",
 "Accounts, decisions and notes survive a restart.",
 "Analysts cannot delete the audit history; there is a read-only Auditor.",
 "Automatic denial no longer refuses customers with a score in the review range.",
 "Test results on thousands of real labelled returns meet the targets agreed with the client.",
 "Automatic tests and the deployment pipeline pass.",
 "Backups restored successfully once, monitoring and alerts live.",
]

NOT_DONE = [
 "I could not sign in with the accounts you listed: the server had restarted and they no longer exist (screenshot 11). Because of this, the screens behind login (Review Queue, Risk Overview, Abuse and Refund Intel, Event Hub, Live Simulator, Batch, Audit Logs, Evidence Studio, Rules and Tests, Integration, REST API, Merchants, Email Reports, Analytics, Admin Panel, Access Control) have no screenshots yet.",
 "Your administrator session was not visible in either Chrome browser I could reach (sessions are not shared between tabs). I did not type the administrator's password anywhere.",
 "To capture those screens: re-create the six accounts on this server (the Create tab; the administrator uses the admin passcode you hold), then tell me, and I will sign in as each role and capture each screen and the role table in section 5.",
]

def sev_pill(s): return f"<span class='pill' style='background:{COL[s]}'>{s}</span>"

def build():
    h = ["""<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Returns Fraud AI Agent: Plain-English Audit and Plan</title><style>
body{font:15px/1.6 -apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#101828;max-width:920px;margin:32px auto;padding:0 20px}
h1{font-size:30px;margin:0}h2{margin-top:40px;border-bottom:2px solid #eaecf0;padding-bottom:6px}h3{margin:0 0 6px}
.sub{color:#475467}table{border-collapse:collapse;width:100%;margin:12px 0;font-size:14px}td,th{border:1px solid #d0d5dd;padding:7px 9px;text-align:left;vertical-align:top}th{background:#f2f4f7}
.pill{color:#fff;border-radius:4px;padding:2px 8px;font-size:12px;font-weight:600;margin-right:8px}
.box{background:#fef3f2;border:1px solid #fda29b;border-radius:8px;padding:14px 18px;margin:16px 0}
.card{border:1px solid #d0d5dd;border-radius:10px;padding:16px 18px;margin:20px 0}.card dt{font-weight:600;margin-top:10px}.card dd{margin:2px 0 0}
.tag{font-size:12px;color:#667085}figure{margin:12px 0}img{max-width:100%;border:1px solid #d0d5dd;border-radius:6px}figcaption{font-size:12.5px;color:#667085}
.note{background:#fffaeb;border:1px solid #fedf89;border-radius:8px;padding:12px 16px}
@media print{body{max-width:none}.card{page-break-inside:avoid}}</style></head><body>"""]
    h.append("<h1>Returns Fraud AI Agent</h1><p class='sub'>Plain-English audit and action plan. Prepared 2026-12-13. The detailed technical version is <code>Returns_Fraud_Audit_Report.html</code> in the same folder.</p>")
    h.append("<h2>1. The short answer</h2><div class='box'><b>The prototype works as a demo but is not safe or reliable enough to go live yet.</b> I found 21 issues: 3 critical, 6 high, 9 medium and 3 low, plus one more issue about user roles found while reading the role rules. The fraud scoring idea is sound. The weak spots are around it: security, where data is stored, who can do what, and how it is deployed.</div>")
    h.append("<p><b>Top five problems, in everyday words</b></p>" + ol([
        "A single shared \"system key\" can change the fraud rules and delete records.",
        "Anyone can download the program's private code from the website (screenshots below).",
        "Everything is stored in temporary memory: a restart wipes accounts and decisions (your own test accounts were wiped).",
        "A good customer was refused without a human check because two rules disagree.",
        "There is no Google Cloud setup, no automatic testing and no backup plan."]))
    h.append("<p><b>How big is the fix?</b> About 5 to 6 weeks for one experienced engineer to reach a launchable state, with the first dangerous gaps closable in the first week.</p>")
    h.append("<h2>2. What was checked and how</h2>" + ul([
        "The app was opened in Chrome and the login, account creation, approval flow and public web addresses were checked. Screenshots in this document come only from the browser.",
        "The program code was read, and automatic checks were run for security and accuracy. Their results are in the technical report, not here.",
        "Each finding below says: what is wrong, why it matters, how to see it yourself in the browser, how to fix it, and roughly how long."]))
    h.append("<p class='tag'>Severity: <b>Critical</b> = fix before anyone uses it. <b>High</b> = fix before launch. <b>Medium</b> = fix soon after. <b>Low</b> = tidy up.</p>")
    h.append("<h2>3. Findings in plain English</h2>")
    for f in F:
        h.append(f"<div class='card'><h3>{sev_pill(f['sev'])}{html.escape(f['title'])}</h3><div class='tag'>Technical ref: {html.escape(f['ref'])} &middot; Status: {html.escape(f['status'])} &middot; Effort: {html.escape(f['effort'])}</div><dl>"
                 f"<dt>What is wrong</dt><dd>{f['plain']}</dd><dt>Why it matters</dt><dd>{f['why']}</dd></dl>")
        for n, c in f["shots"]: h.append(img(n, c))
        h.append("<b>How to check it yourself (for your Loom)</b>" + ol(f["check"]))
        h.append(f"<p><b>How to fix it:</b> {f['fix']}</p></div>")
    h.append("<h2>4. Your test accounts and what each should be able to do</h2><p>Passwords are in your own list and are deliberately not repeated here.</p><table><tr><th>#</th><th>Role</th><th>User ID</th><th>What this role should reach</th></tr>" + "".join(f"<tr><td>{a}</td><td>{b}</td><td>{c}</td><td>{d}</td></tr>" for a, b, c, d in ACCOUNTS) + "</table>")
    h.append("<p>The Platform Administrator signs in with Google or the admin passcode. Use that account to approve the others.</p>")
    h.append("<h2>5. Role test checklist (to record in the Loom)</h2><p>Sign in as each role and tick what you see. The <b>Expected</b> columns come from the role rules in the code. A mismatch is a bug.</p><table><tr><th>Question</th><th>Fraud Analyst (1, 4)</th><th>Store Manager (2, 5)</th><th>Support Agent (3)</th><th>Observed</th></tr>" + "".join(f"<tr><td>{a}</td><td>{b}</td><td>{c}</td><td>{d}</td><td>&#9744;</td></tr>" for a, b, c, d in ROLE_TESTS) + "</table>")
    h.append("<h2>6. Step-by-step plan to record your Loom (about 10 minutes)</h2>" + ol([
        "<b>Start (30 s):</b> say what the project is and show section 1 of this document.",
        "<b>Login screen (1 min):</b> create an account with an email as User ID, show the error; use a plain name, show the approval wall.",
        "<b>Code leak (2 min):</b> open /server.ts, /src/server/rbacAuth.ts, /firestore.rules, then /.env (blocked).",
        "<b>Public status page (1 min):</b> /api/v1/health, then /api/v1/decisions (refused).",
        "<b>Accounts vanish (1 min):</b> try a listed account and show \"Invalid user ID or password\".",
        "<b>Google sign-in (1 min):</b> show the unauthorized-domain error and the Firebase list.",
        "<b>Roles (3 min):</b> sign in as Analyst, then Support Agent; fill the table in section 5; show the audit-history clear button.",
        "<b>Close (30 s):</b> read the verdict and the first two phases of the plan."]))
    h.append("<h2>7. Action plan</h2><table><tr><th>Phase</th><th>When</th><th>What happens</th><th>Result</th></tr>" + "".join(f"<tr><td><b>{a}</b></td><td>{b}</td><td>{c}</td><td>{d}</td></tr>" for a, b, c, d in PHASES) + "</table>")
    h.append("<h2>8. Go-live checklist</h2><p>Launch only when every box can be ticked.</p><ul style='list-style:none;padding-left:4px'>" + "".join(f"<li>&#9744; {g}</li>" for g in GO_LIVE) + "</ul>")
    h.append("<h2>9. What is not done yet (please read)</h2><div class='note'>" + ul(NOT_DONE) + "</div>")
    h.append("<h2>10. Glossary</h2><table><tr><th>Term</th><th>Meaning</th></tr>"
             "<tr><td>API key / system key</td><td>A shared password that lets other software talk to this system.</td></tr>"
             "<tr><td>Role-based access (RBAC)</td><td>Giving each person only the screens and actions their job needs.</td></tr>"
             "<tr><td>Audit trail</td><td>A tamper-proof history of who did what.</td></tr>"
             "<tr><td>Production mode</td><td>The safe way to run the app for real users, as opposed to the developer mode.</td></tr>"
             "<tr><td>Google Cloud Run / Cloud SQL / Secret Manager</td><td>Google's hosting, database and password vault services.</td></tr>"
             "<tr><td>False positive</td><td>A good customer wrongly flagged as fraud.</td></tr></table></body></html>")
    return "".join(h)

open(os.path.join(HERE, "Returns_Fraud_Audit_Plain_English.html"), "w").write(build())
print("ok")
