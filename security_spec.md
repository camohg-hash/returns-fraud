# Security Specification — Returns Fraud Agent RBAC

## 1. Data Invariants

1. **Identity Binding**: Every `/users/{userId}` document must have `uid == userId == request.auth.uid` on self-creation, and `uid` and `createdAt` are strictly immutable after creation.
2. **Prevent Self-Assigned Privileged Roles**: Non-admin users creating their own `/users/{userId}` document may only initialize `role == "support_agent"` and `status == "active"`. Only verified admins (`isAdmin()`) may assign `store_manager` or `fraud_analyst` roles or change `role`/`status` during updates.
3. **PII Isolation & Atomicity**: Operator email addresses are never stored on `/users/{userId}`; they live exclusively in `/users/{userId}/private/account`, readable only by the owner (`isOwner(userId)`) or an admin (`isAdmin()`), and creation requires the parent `/users/{userId}` document to exist atomically (`existsAfter`).
4. **Verified Authentication**: All standard Firestore writes require an authenticated user with `request.auth.token.email_verified == true`.
5. **Immutable Audit Trail**: `/rbacAudit/{eventId}` documents are strictly append-only (`update` and `delete` are denied for everyone), require `actorUid == request.auth.uid`, require `createdAt == request.time`, and validate that the parent `/users/{actorUid}` profile exists and matches `actorRole`.
6. **Strict List Enforcement**: Every `allow list` rule evaluates `resource.data` directly (owner or bootstrapped verified admin email) without blanket `isSignedIn()` reads or `get()`/`exists()` calls inside `list`.
7. **Path & Size Hardening**: All single-document operations validate document IDs via `isValidId()` (`^[a-zA-Z0-9_\-]+$`, `<= 128` chars), and every string field enforces explicit `.size()` and blueprint pattern bounds.

## 2. The "Dirty Dozen" Adversarial Payloads

| # | Attack Vector | Target Path | Adversarial Payload / Condition | Expected Result |
|---|---|---|---|---|
| 1 | Self-Assigned Privileged Role on Create | `/users/uid_alice` | `create` by non-admin `uid_alice` with `role: "fraud_analyst"` | `PERMISSION_DENIED` |
| 2 | Role Escalation on Update | `/users/uid_alice` | `update` by owner `uid_alice` changing `role: "store_manager"` | `PERMISSION_DENIED` |
| 3 | Shadow / Ghost Field Injection | `/users/uid_alice` | `create` with extra field `isAdmin: true` | `PERMISSION_DENIED` |
| 4 | Unverified Email Admin Spoofing | `/users/uid_bob` | `update` with `token.email: "Camohg@gmail.com"`, `token.email_verified: false` | `PERMISSION_DENIED` |
| 5 | Cross-User PII Snooping | `/users/uid_bob/private/account` | `get` by authenticated non-owner `uid_alice` | `PERMISSION_DENIED` |
| 6 | Identity Spoofing on Profile Create | `/users/uid_bob` | `create` by `uid_alice` with `uid: "uid_bob"` | `PERMISSION_DENIED` |
| 7 | Client Timestamp Backdating | `/users/uid_alice` | `create` with client-forged `createdAt` != `request.time` | `PERMISSION_DENIED` |
| 8 | Immutable Field Tampering | `/users/uid_alice` | `update` modifying `createdAt` or `uid` | `PERMISSION_DENIED` |
| 9 | Resource Poisoning (Oversized ID / String) | `/users/<200-char-id>` | `create` with `displayName` of 500 chars or 200-char document ID | `PERMISSION_DENIED` |
| 10 | Value Poisoning on Allowed Update Field | `/users/uid_alice` | `update` setting `displayName: 12345` (invalid type) | `PERMISSION_DENIED` |
| 11 | Orphaned Private Account Write | `/users/uid_orphan/private/account` | `create` without parent `/users/uid_orphan` existing | `PERMISSION_DENIED` |
| 12 | Audit Log Tampering / Role Spoofing | `/rbacAudit/evt_001` | `update`/`delete` on existing audit log OR `create` with mismatched `actorRole` | `PERMISSION_DENIED` |
