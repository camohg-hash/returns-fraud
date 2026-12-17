Use the Miro tools to create a brand-new board from scratch and build the whole project map on it.

Step 1. Create a new Miro board named "Returns Fraud Agent: modules and flows". If the Miro tools cannot create a board, tell me, and I will make an empty one and give you the link. Do not reuse an existing board. Tell me the board link when it exists.

Step 2. Read these files in this project:
- audit-docs/PROJECT_GUIDE.md (sections 3 and 4 describe every module and how each one works)
- audit-docs/flows/*.mmd (12 Mermaid flowcharts)

Step 3. Build the board in this order, top to bottom:

A. Overview row
   - One large title sticky: "Returns Fraud Agent".
   - Four coloured legend stickies: blue outline diamond = decision; pink = error or blocked; orange = database or memory store; light blue = start.
   - One frame "How it fits together" with the architecture flow (01-architecture).

B. Module map
   - One frame per group from section 3 of the guide: "Frontend screens", "Fraud engine", "Server modules", "Backend API", "Firebase".
   - Inside each frame, one sticky note per module with its name in bold and its bullet-point functions underneath. Use a different sticky colour for each group.

C. Flow frames, one per Mermaid file, in file-number order, in a grid with space between frames:
   - 02a-scoring-request-checks: Scoring one return, part 1: request checks
   - 02b-scoring-and-outcome: Scoring one return, part 2: scoring and outcome
   - 03-authentication: Signing in: accounts, MFA, QR, Google
   - 04-rms-webhook: Return arrives from a returns platform (webhook)
   - 05-event-ingestion: Events from POS, gift card and money order systems
   - 06-analyst-review: Analyst reviews a flagged return
   - 07-merchant-tenants: Merchant onboarding and API keys
   - 08-alerts: Alerts
   - 09-policy-rules: Changing the rules (policy)
   - 10-ghost-returns-and-images: Ghost returns and evidence images
   - 11-audit-workflow: How the audit runs
   For each flow: draw every box as a rectangle shape, every `{...}` node as a decision diamond, every `[(...)]` node as a cylinder, and connect them with arrows following the edges. Put each `-->|"label"|` text on its connector.
   Colours: decision diamonds with a blue outline; error boxes (labels starting 401, 400, 403, 429, 503, Blocked, Rejected) pink; the first box of each flow light blue; database boxes orange; `approve` green, `manual_review` yellow, `deny` pink.

D. Testing row
   - One frame "How testing is done" with one sticky per module test from section 5.2 of the guide (module, what to do, what a pass looks like).
   - One frame "Early findings to verify" with one sticky per item in section 6.

Work through one frame at a time. Make every shape editable (no images). When finished, list the frames you created and anything you could not finish.
