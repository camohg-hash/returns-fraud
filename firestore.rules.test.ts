/**
 * Firestore Security Rules Test Suite — Dirty Dozen Verification
 *
 * Verifies all 12 adversarial payloads from security_spec.md against firestore.rules.
 * Run with Firebase Emulator Suite (`@firebase/rules-unit-testing`) when an emulator
 * is available in CI/local environments.
 */

export interface DirtyDozenScenario {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  actor: {
    uid: string | null;
    email?: string;
    email_verified?: boolean;
  };
  payload?: Record<string, unknown>;
  expectedOutcome: 'PERMISSION_DENIED';
  enforcedBy: string;
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenScenario[] = [
  {
    id: 1,
    name: 'Self-Assigned Privileged Role on Create',
    operation: 'create',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'uid_alice',
      userId: 'alice-mgr',
      displayName: 'Alice',
      role: 'fraud_analyst',
      storeId: 'STORE-01',
      status: 'active',
      createdAt: '<SERVER_TIMESTAMP>',
      updatedAt: '<SERVER_TIMESTAMP>',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'Non-admin /users create restricts role == "support_agent" and status == "active"',
  },
  {
    id: 2,
    name: 'Role Escalation on Update',
    operation: 'update',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: { role: 'store_manager', updatedAt: '<SERVER_TIMESTAMP>' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'Owner update affectedKeys().hasOnly(["displayName", "storeId", "updatedAt"])',
  },
  {
    id: 3,
    name: 'Shadow / Ghost Field Injection',
    operation: 'create',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'uid_alice',
      userId: 'alice-cs',
      displayName: 'Alice',
      role: 'support_agent',
      storeId: '',
      status: 'active',
      isAdmin: true,
      createdAt: '<SERVER_TIMESTAMP>',
      updatedAt: '<SERVER_TIMESTAMP>',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'isValidUserProfile enforces data.keys().hasOnly([...])',
  },
  {
    id: 4,
    name: 'Unverified Email Admin Spoofing',
    operation: 'update',
    path: '/users/uid_bob',
    actor: { uid: 'uid_attacker', email: 'Camohg@gmail.com', email_verified: false },
    payload: { role: 'fraud_analyst', updatedAt: '<SERVER_TIMESTAMP>' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'isBootstrappedAdmin() requires request.auth.token.email_verified == true',
  },
  {
    id: 5,
    name: 'Cross-User PII Snooping',
    operation: 'get',
    path: '/users/uid_bob/private/account',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: '/users/{userId}/private/{docId} restricts get to isOwner(userId) || isAdmin()',
  },
  {
    id: 6,
    name: 'Identity Spoofing on Profile Create',
    operation: 'create',
    path: '/users/uid_bob',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'uid_bob',
      userId: 'bob-cs',
      displayName: 'Bob',
      role: 'support_agent',
      storeId: '',
      status: 'active',
      createdAt: '<SERVER_TIMESTAMP>',
      updatedAt: '<SERVER_TIMESTAMP>',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'create requires uid == userId && (isOwner(userId) || isAdmin())',
  },
  {
    id: 7,
    name: 'Client Timestamp Backdating',
    operation: 'create',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'uid_alice',
      userId: 'alice-cs',
      displayName: 'Alice',
      role: 'support_agent',
      storeId: '',
      status: 'active',
      createdAt: '2020-01-01T00:00:00Z',
      updatedAt: '2020-01-01T00:00:00Z',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'create enforces incoming().createdAt == request.time && incoming().updatedAt == request.time',
  },
  {
    id: 8,
    name: 'Immutable Field Tampering',
    operation: 'update',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: { createdAt: '<SERVER_TIMESTAMP>', updatedAt: '<SERVER_TIMESTAMP>' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'update enforces incoming().createdAt == existing().createdAt && affectedKeys().hasOnly(...)',
  },
  {
    id: 9,
    name: 'Resource Poisoning (Oversized ID & String)',
    operation: 'create',
    path: `/users/${'a'.repeat(160)}`,
    actor: { uid: 'a'.repeat(160), email: 'alice@example.com', email_verified: true },
    payload: {
      uid: 'a'.repeat(160),
      userId: 'alice-cs',
      displayName: 'X'.repeat(500),
      role: 'support_agent',
      storeId: '',
      status: 'active',
      createdAt: '<SERVER_TIMESTAMP>',
      updatedAt: '<SERVER_TIMESTAMP>',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'isValidId(userId) enforces size <= 128 and displayName.size() <= 60',
  },
  {
    id: 10,
    name: 'Value Poisoning on Allowed Update Field',
    operation: 'update',
    path: '/users/uid_alice',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: { displayName: 12345, updatedAt: '<SERVER_TIMESTAMP>' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'isValidUserProfile(incoming()) wraps the entire update block and enforces displayName is string',
  },
  {
    id: 11,
    name: 'Orphaned Private Account Write',
    operation: 'create',
    path: '/users/uid_orphan/private/account',
    actor: { uid: 'uid_orphan', email: 'orphan@example.com', email_verified: true },
    payload: {
      uid: 'uid_orphan',
      email: 'orphan@example.com',
      authProvider: 'google',
      createdAt: '<SERVER_TIMESTAMP>',
      updatedAt: '<SERVER_TIMESTAMP>',
    },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: 'existsAfter(/databases/$(database)/documents/users/$(userId)) enforces atomic parent presence',
  },
  {
    id: 12,
    name: 'Audit Log Tampering & Role Spoofing',
    operation: 'update',
    path: '/rbacAudit/evt_001',
    actor: { uid: 'uid_alice', email: 'alice@example.com', email_verified: true },
    payload: { summary: 'Erased evidence' },
    expectedOutcome: 'PERMISSION_DENIED',
    enforcedBy: '/rbacAudit/{eventId} sets allow update, delete: if false and create verifies parent role match',
  },
];
