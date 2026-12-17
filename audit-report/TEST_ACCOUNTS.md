# Test accounts (local dev only)

The server keeps accounts in memory, so every restart of `npm run dev` deletes them. Re-create after a restart.

| User ID | Password | Role | State |
|---|---|---|---|
| `audit.analyst` | `AuditTest#2026-Alpha9` | default (analyst) | Created 2026-12-13, pending administrator verification |

Notes
- User ID cannot contain `@` (see BUG-04).
- Verification needs an admin. To make an admin account, register another ID and type the `MERCHANT_ADMIN_VERIFICATION_KEY` value from `.env` in the Admin Verification Code field yourself.
- Do not use these values anywhere except localhost.
