# Returns Fraud Agent: questions for the client

Please reply with the number and your answer, for example "1: Firestore".

## Data storage
1. Which database should we use: Firestore, Cloud SQL, or both?
2. How long should returns, decisions and logs be kept?

## Fraud scoring
3. Can you send 500 or more past returns marked fraud or genuine, to measure accuracy?
4. Should return R0021 (score 50) be denied, even though the deny line is 65?
5. Above what amount must a person always review a return, whatever its score?
6. Should the sandbox limits also apply to a live shop key?
7. Should a return with a typo or missing reason go to manual review?
8. Should automation ever approve a return that was sent to manual review?
9. Should the "ML score" be a real trained model, or just be renamed "rule-based estimate"?

## Rules
10. Which numbers must each shop be able to change (return window, velocity limits, new-account age)?
11. Should the app refuse late returns, or only score the risk?

## Returns API
12. Should a return be refused if its shop ID does not exist or the shop is suspended?
13. Should a return be refused if it carries its own rules, instead of using the shop's saved rules?
14. Should the batch route follow the same rules and checks as the single return route?
15. Should bad data (wrong date, negative price or quantity) be refused with an error?
16. Which returns platforms (Shopify, Loop, Narvar, other) must we connect first?

## Shops
17. Which merchant form is the real one: "Merchant Onboarding" or "Provision Merchant"?
18. Should a shop's read-only scope list limit what its API key can do?
19. When a key is rotated, should the old key stop at once or work for a grace period?
20. Are plans paid for, and is Stripe acceptable?
21. Is a plan limit counted in API calls or in returns?
22. If a plan payment fails, should we give a grace period, downgrade or suspend?
23. For a return with no shop ID, should the app guess the shop or leave it unassigned?

## Roles
24. Can Fraud Analysts and Store Managers override decisions and create shops, or only the admin?
25. Should a Support Agent see all shops or only assigned shops?
26. Should the admin be able to edit permissions, or are 5 fixed roles enough?
27. Is one admin account still what you want?

## Review Queue, Audit Logs and Batch screen
28. Should overrides, notes and flags be shared with all staff and sent back to the shop's returns platform?
29. Should Audit Logs show only the selected shop's decisions?
30. Should the Batch screen score on the server for a chosen shop, instead of in the browser?

## Alerts, ghost returns, AI and hosting
31. Which email addresses should alerts and reports go to?
32. Which warehouse or returns system should the Ghost Return Monitor connect to?
33. Can you give us a Gemini key with a low spending limit to test the AI features?
34. Should the AI features (voice notes, Evidence Studio images) stay, and who may use them?
35. Which Google Cloud project and region will host the live app?
36. How many returns per day should it handle?
