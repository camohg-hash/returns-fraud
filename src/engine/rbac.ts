export type UserRole =
  | 'merchant_user'
  | 'store_manager'
  | 'fraud_analyst'
  | 'support_agent'
  | 'auditor';

export type ExemptOperationalRole =
  | 'store_manager'
  | 'fraud_analyst'
  | 'support_agent'
  | 'auditor';

export type AccountStatus = 'active' | 'suspended';

export type VerificationStatus = 'verified' | 'pending_verification' | 'rejected';

export type OnboardingReadOnlyScope =
  | 'only_request'
  | 'read_orders'
  | 'read_customers'
  | 'read_returns'
  | 'read_users';

export type DataAccessScope =
  | OnboardingReadOnlyScope
  | 'write_returns'
  | 'write_policy'
  | 'manage_users';

export const ONBOARDING_READ_ONLY_SCOPES: readonly OnboardingReadOnlyScope[] = [
  'only_request',
  'read_orders',
  'read_customers',
  'read_returns',
  'read_users',
] as const;

export const EXEMPT_OPERATIONAL_ROLES: readonly ExemptOperationalRole[] = [
  'store_manager',
  'fraud_analyst',
  'support_agent',
  'auditor',
] as const;

export const ALL_USER_ROLES: UserRole[] = [
  'store_manager',
  'fraud_analyst',
  'support_agent',
  'auditor',
  'merchant_user',
];

export type WorkspaceViewId =
  | 'queue'
  | 'risk_overview'
  | 'merchants'
  | 'email_reports'
  | 'audit_logs'
  | 'events_hub'
  | 'abuse_refund'
  | 'evaluator'
  | 'batch'
  | 'rest_api'
  | 'integration'
  | 'connections'
  | 'images'
  | 'rules'
  | 'analytics_dashboard'
  | 'access_control'
  | 'team'
  | 'admin_panel';

export type RbacPermission =
  | 'queue:view'
  | 'queue:override_decision'
  | 'queue:flag'
  | 'queue:remove'
  | 'queue:add_note'
  | 'queue:export_csv'
  | 'queue:simulate_incoming'
  | 'risk_overview:view'
  | 'tenants:view'
  | 'tenants:manage'
  | 'email_reports:view'
  | 'email_reports:manage_templates'
  | 'audit_logs:view'
  | 'audit_logs:export_csv'
  | 'audit_logs:clear'
  | 'events_hub:view'
  | 'events_hub:ingest'
  | 'abuse_refund:view'
  | 'evaluator:view'
  | 'evaluator:add_to_queue'
  | 'batch:execute'
  | 'rest_api:access'
  | 'integration:manage'
  | 'images:use'
  | 'rules:view'
  | 'rules:edit'
  | 'analytics:view'
  | 'rbac:manage_users'
  | 'team:manage'
  | 'admin:panel';

export type AuthSource = 'server_password' | 'google';

export interface AuthenticatedUser {
  uid: string;
  userId: string;
  displayName: string;
  role: UserRole;
  storeId: string;
  status: AccountStatus;
  scopes: DataAccessScope[];
  authSource: AuthSource;
  email?: string;
  createdAt: string;
  updatedAt: string;
  isAdmin?: boolean;
  verificationStatus?: VerificationStatus;
  backendVerified?: boolean;
  verifiedAt?: string | null;
  verifiedBy?: string | null;
  mfaEnabled?: boolean;
  mfaVerified?: boolean;
  mfaRequired?: boolean;
}

export interface MerchantOnboardingRecord {
  onboardingId: string;
  merchantName: string;
  storeDomain: string;
  platform: 'shopify' | 'loop' | 'narvar' | 'pos_store' | 'custom';
  scopes: OnboardingReadOnlyScope[];
  createdByUserId: string;
  createdByRole: UserRole;
  status: 'active';
  createdAt: string;
}

export interface RbacAuditRecord {
  eventId: string;
  actorUid: string;
  actorUserId: string;
  actorRole: UserRole;
  action:
    | 'account_created'
    | 'sign_in'
    | 'role_updated'
    | 'merchant_onboarded'
    | 'scope_denied'
    | 'queue_override'
    | 'flag_updated'
    | 'policy_updated'
    | 'verification_challenge_issued'
    | 'account_verified'
    | 'account_verification_rejected'
    | 'verification_denied'
    | 'google_session_verified'
    | 'mfa_enrolled'
    | 'mfa_verified'
    | 'mfa_denied'
    | 'sandbox_rule_blocked'
    | 'sandbox_rules_updated'
    | 'account_locked'
    | 'ip_blocked'
    | 'invitation_created'
    | 'invitation_accepted'
    | 'invitation_failed'
    | 'invitation_revoked'
    | 'password_reset_requested'
    | 'password_reset_completed'
    | 'password_changed'
    | 'permissions_updated'
    | 'shop_link_updated'
    | 'audit_clear_blocked'
    | 'payment_recorded'
    | 'payment_voided'
    | 'plan_changed'
    | 'billing_prices_updated'
    | 'connections_updated'
    | 'customer_reply_sent'
    | 'evidence_image_saved'
    | 'evidence_image_deleted'
    | 'customer_data_erased'
    | 'api_key_rotated'
    | 'shop_counters_reset'
    | 'burst_test_run'
    | 'shop_status_changed'
    | 'sessions_revoked'
    | 'account_edited'
    | 'account_deleted'
    | 'shop_edited'
    | 'shop_deleted'
    | 'note_edited'
    | 'note_deleted'
    | 'api_admin_action';
  targetId: string;
  summary: string;
  createdAt: string;
}

// Validation boundaries for accounts and scopes (shared by the sign-in screens and the server)
export const USER_ID_MIN_LEN = 3;
export const USER_ID_MAX_LEN = 32;
export const USER_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export const DISPLAY_NAME_MIN_LEN = 2;
export const DISPLAY_NAME_MAX_LEN = 60;

export const STORE_ID_MAX_LEN = 32;
export const STORE_ID_REGEX = /^[a-zA-Z0-9_-]*$/;

export const MERCHANT_NAME_MIN_LEN = 2;
export const MERCHANT_NAME_MAX_LEN = 80;
export const STORE_DOMAIN_MIN_LEN = 3;
export const STORE_DOMAIN_MAX_LEN = 120;
export const STORE_DOMAIN_REGEX = /^[a-zA-Z0-9.-]+$/;

/**
 * One rule for a shop's web address, used on the screen and on the server (SHOP-05).
 * Cleans it up (spaces, https://, path, trailing dot, capitals) and then checks it is a real domain name.
 */
export function normalizeStoreDomain(
  raw: unknown
): { ok: true; domain: string } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'Enter the shop domain, for example shop.example.com.' };
  let d = raw.trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, ''); // https://
  d = d.replace(/^www\./, '');
  d = d.split(/[/?#]/)[0]; // path, query
  d = d.replace(/:\d+$/, ''); // :443
  d = d.replace(/\.+$/, ''); // trailing dot
  if (d.length < STORE_DOMAIN_MIN_LEN || d.length > STORE_DOMAIN_MAX_LEN) {
    return { ok: false, error: `The domain must be ${STORE_DOMAIN_MIN_LEN} to ${STORE_DOMAIN_MAX_LEN} characters, for example shop.example.com.` };
  }
  const labels = d.split('.');
  const labelOk = (l: string) => l.length >= 1 && l.length <= 63 && /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l);
  if (labels.length < 2 || !labels.every(labelOk)) {
    return { ok: false, error: 'That is not a valid domain. Use letters, numbers and hyphens in parts separated by single dots, for example shop.example.com.' };
  }
  if (!/^[a-z]{2,24}$/.test(labels[labels.length - 1])) {
    return { ok: false, error: 'The domain must end with a real extension such as .com or .co.uk.' };
  }
  return { ok: true, domain: d };
}

/** New passwords need at least 12 characters (AUTH-07). Older, shorter passwords still sign in until changed. */
export const PASSWORD_MIN_LEN = 12;
export const PASSWORD_MAX_LEN = 128;
export const EMAIL_MAX_LEN = 160;
export const EMAIL_REGEX = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
export const USER_ID_HELP = 'Letters, numbers, dots (.), underscores (_) and hyphens (-), 3 to 32 characters.';

export function normalizeEmail(raw: string): string {
  return (raw ?? '').trim().toLowerCase();
}

export function isValidEmail(raw: string): boolean {
  const email = normalizeEmail(raw);
  return email.length >= 5 && email.length <= EMAIL_MAX_LEN && EMAIL_REGEX.test(email);
}

export interface RoleDefinition {
  id: UserRole;
  label: string;
  shortLabel: string;
  exemptFromOnboardingLock: boolean;
  description: string;
  scopeSummary: string;
  badgeClass: string;
  dotClass: string;
  scopes: DataAccessScope[];
  permissions: RbacPermission[];
  allowedViews: WorkspaceViewId[];
}

export const ROLE_DEFINITIONS: Record<UserRole, RoleDefinition> = {
  store_manager: {
    id: 'store_manager',
    label: 'Store Manager',
    shortLabel: 'Store Mgr',
    exemptFromOnboardingLock: true,
    description:
      'Exempt operational role overseeing store return reviews, POS & gift card alerts, daily reports, and team access.',
    scopeSummary: 'Queue Decisions · Daily Reports · Audit Read · POS Events · Team RBAC',
    badgeClass: 'bg-sky-500/15 text-sky-300 border-sky-500/40',
    dotClass: 'bg-sky-400',
    scopes: [
      'only_request',
      'read_orders',
      'read_customers',
      'read_returns',
      'read_users',
      'write_returns',
      'manage_users',
    ],
    permissions: [
      'queue:view',
      'queue:override_decision',
      'queue:flag',
      'queue:add_note',
      'queue:export_csv',
      'queue:simulate_incoming',
      'risk_overview:view',
      'tenants:manage',
      'audit_logs:view',
      'audit_logs:export_csv',
      'events_hub:view',
      'abuse_refund:view',
      'evaluator:view',
      'evaluator:add_to_queue',
      'images:use',
      'team:manage',
    ],
    allowedViews: [
      'queue',
      'risk_overview',
      'merchants',
      'email_reports',
      'audit_logs',
      'events_hub',
      'abuse_refund',
      'evaluator',
      'images',
      'rules',
      'analytics_dashboard',
      'access_control',
    ],
  },
  fraud_analyst: {
    id: 'fraud_analyst',
    label: 'Fraud Analyst',
    shortLabel: 'Analyst',
    exemptFromOnboardingLock: true,
    description:
      'Exempt operational role with full investigative, scoring policy, REST API, batch CLI, and automated reporting access.',
    scopeSummary: 'Full Workspace · Policy Rules · REST API · Batch CLI · Audit & Reports',
    badgeClass: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
    dotClass: 'bg-emerald-400',
    scopes: [
      'only_request',
      'read_orders',
      'read_customers',
      'read_returns',
      'read_users',
      'write_returns',
      'write_policy',
      'manage_users',
    ],
    permissions: [
      'queue:view',
      'queue:override_decision',
      'queue:flag',
      'queue:remove',
      'queue:add_note',
      'queue:export_csv',
      'queue:simulate_incoming',
      'risk_overview:view',
      'tenants:manage',
      'email_reports:manage_templates',
      'audit_logs:view',
      'audit_logs:export_csv',
      'events_hub:view',
      'events_hub:ingest',
      'abuse_refund:view',
      'evaluator:view',
      'evaluator:add_to_queue',
      'images:use',
      'rules:edit',
    ],
    allowedViews: [
      'queue',
      'risk_overview',
      'merchants',
      'email_reports',
      'audit_logs',
      'events_hub',
      'abuse_refund',
      'evaluator',
      'batch',
      'rest_api',
      'integration',
      'images',
      'rules',
      'analytics_dashboard',
      'access_control',
      'admin_panel',
    ],
  },
  support_agent: {
    id: 'support_agent',
    label: 'Customer Support Agent',
    shortLabel: 'Support',
    exemptFromOnboardingLock: true,
    description:
      'Exempt frontline care role with queue inspection, customer-safe return summaries, simulator, and evidence tools.',
    scopeSummary: 'Queue Inspection · Customer Summaries · Return Simulator · Evidence Viewer',
    badgeClass: 'bg-amber-500/15 text-amber-200 border-amber-500/40',
    dotClass: 'bg-amber-400',
    scopes: [
      'only_request',
      'read_orders',
      'read_customers',
      'read_returns',
      'read_users',
    ],
    permissions: [
      'queue:view',
      'queue:add_note',
      'queue:export_csv',
      'risk_overview:view',
      'evaluator:view',
      'images:use',
    ],
    allowedViews: ['queue', 'risk_overview', 'evaluator', 'images', 'access_control'],
  },
  auditor: {
    id: 'auditor',
    label: 'Auditor (Read-Only)',
    shortLabel: 'Auditor',
    exemptFromOnboardingLock: true,
    description:
      'Read-only reviewer: can look at the queue, audit logs, reports and event history, but cannot change anything.',
    scopeSummary: 'Queue · Audit Logs · Reports · Events (read-only)',
    badgeClass: 'bg-violet-500/15 text-violet-300 border-violet-500/40',
    dotClass: 'bg-violet-400',
    scopes: [
      'only_request',
      'read_orders',
      'read_customers',
      'read_returns',
      'read_users',
    ],
    permissions: [
      'queue:view',
      'queue:export_csv',
      'risk_overview:view',
      'audit_logs:view',
      'audit_logs:export_csv',
      'events_hub:view',
      'abuse_refund:view',
    ],
    allowedViews: [
      'queue',
      'risk_overview',
      'audit_logs',
      'events_hub',
      'abuse_refund',
      'rules',
      'analytics_dashboard',
      'access_control',
    ],
  },
  merchant_user: {
    id: 'merchant_user',
    label: 'Merchant / Onboarding User',
    shortLabel: 'Merchant',
    exemptFromOnboardingLock: false,
    description:
      'Strictly locked to least-privilege read-only onboarding scopes: only_request, read_orders, read_customers, read_returns, and read_users.',
    scopeSummary: 'only_request · read_orders · read_customers · read_returns · read_users',
    badgeClass: 'bg-neutral-800/80 text-neutral-200 border-neutral-600',
    dotClass: 'bg-neutral-400',
    scopes: [...ONBOARDING_READ_ONLY_SCOPES],
    permissions: [
      'queue:view',
      'queue:export_csv',
      'risk_overview:view',
      'evaluator:view',
    ],
    allowedViews: ['queue', 'risk_overview', 'evaluator', 'access_control'],
  },
};

export const SCOPE_METADATA: Record<
  OnboardingReadOnlyScope,
  { label: string; description: string }
> = {
  only_request: {
    label: 'only_request',
    description: 'Submit evaluation requests only; cannot mutate or override decisions.',
  },
  read_orders: {
    label: 'read_orders',
    description: 'Read-only access to order metadata, dates, and SKU values.',
  },
  read_customers: {
    label: 'read_customers',
    description: 'Read-only access to customer profiles and historical return ratios.',
  },
  read_returns: {
    label: 'read_returns',
    description: 'Read-only visibility into return requests, risk scores, and flags.',
  },
  read_users: {
    label: 'read_users',
    description: 'Read-only access to operator directory; cannot create or alter user roles.',
  },
};

export const PERMISSION_CATALOG: Array<{
  id: RbacPermission;
  group: string;
  label: string;
}> = [
  { id: 'queue:view', group: 'Review Queue', label: 'Inspect return queue & customer summaries' },
  { id: 'queue:override_decision', group: 'Review Queue', label: 'Approve / deny decision overrides' },
  { id: 'queue:flag', group: 'Review Queue', label: 'Flag or clear suspicious returns' },
  { id: 'queue:remove', group: 'Review Queue', label: 'Remove requests from queue' },
  { id: 'queue:add_note', group: 'Review Queue', label: 'Add collaborative analyst notes & override reasoning' },
  { id: 'queue:export_csv', group: 'Review Queue', label: 'Export evaluated queue CSV' },
  { id: 'queue:simulate_incoming', group: 'Review Queue', label: 'Dispatch live simulated return events' },
  { id: 'risk_overview:view', group: 'Reporting & Audit', label: 'View Risk Overview distributions (regions & loyalty tiers)' },
  { id: 'email_reports:view', group: 'Reporting & Audit', label: 'Generate daily email summaries' },
  { id: 'email_reports:manage_templates', group: 'Reporting & Audit', label: 'Save & delete report templates' },
  { id: 'audit_logs:view', group: 'Reporting & Audit', label: 'View compliance audit logs, trends & heatmap' },
  { id: 'audit_logs:export_csv', group: 'Reporting & Audit', label: 'Export visible audit log history as CSV' },
  { id: 'audit_logs:clear', group: 'Reporting & Audit', label: 'Clear workspace audit history' },
  { id: 'events_hub:view', group: 'Operations & API', label: 'Monitor multi-system event hub' },
  { id: 'events_hub:ingest', group: 'Operations & API', label: 'Ingest & replay external events' },
  { id: 'abuse_refund:view', group: 'Operations & API', label: 'Inspect return abuse & gift card fraud intel' },
  { id: 'evaluator:view', group: 'Operations & API', label: 'Run live return simulator (only_request)' },
  { id: 'evaluator:add_to_queue', group: 'Operations & API', label: 'Commit simulated returns into queue' },
  { id: 'batch:execute', group: 'Engineering & Policy', label: 'Run Batch CLI JSONL processing' },
  { id: 'rest_api:access', group: 'Engineering & Policy', label: 'Use REST API explorer & webhooks' },
  { id: 'integration:manage', group: 'Engineering & Policy', label: 'Configure RMS adapters & routing' },
  { id: 'images:use', group: 'Operations & API', label: 'Generate & edit AI evidence images' },
  { id: 'rules:view', group: 'Engineering & Policy', label: 'View scoring thresholds & signal weights' },
  { id: 'rules:edit', group: 'Engineering & Policy', label: 'Modify scoring thresholds & weights' },
  { id: 'analytics:view', group: 'Reporting & Audit', label: 'View admin platform usage analytics dashboard' },
  { id: 'tenants:view', group: 'Multi-Merchant Scale', label: 'View assigned merchant tenant profile & quota' },
  { id: 'tenants:manage', group: 'Multi-Merchant Scale', label: 'Provision merchants, rotate API keys & manage tenant quotas' },
  { id: 'rbac:manage_users', group: 'Access Control', label: 'Manage workspace team roles & account status' },
  { id: 'team:manage', group: 'Access Control', label: 'Manage the people of their own shop (approve, invite, roles, deactivate)' },
  { id: 'admin:panel', group: 'Administration', label: 'Access unified Platform Administrator control panel' },
];

export function isValidRole(value: unknown): value is UserRole {
  return (
    value === 'merchant_user' ||
    value === 'store_manager' ||
    value === 'fraud_analyst' ||
    value === 'support_agent' ||
    value === 'auditor'
  );
}

export function isExemptOperationalRole(
  role: UserRole | null | undefined
): role is ExemptOperationalRole {
  return (
    role === 'store_manager' ||
    role === 'fraud_analyst' ||
    role === 'support_agent' ||
    role === 'auditor'
  );
}

export function isOnboardingReadOnlyScope(value: unknown): value is OnboardingReadOnlyScope {
  return (
    typeof value === 'string' &&
    (ONBOARDING_READ_ONLY_SCOPES as readonly string[]).includes(value)
  );
}

export function isValidAccountStatus(value: unknown): value is AccountStatus {
  return value === 'active' || value === 'suspended';
}

export function isValidVerificationStatus(value: unknown): value is VerificationStatus {
  return (
    value === 'verified' ||
    value === 'pending_verification' ||
    value === 'rejected'
  );
}

export function getScopesForRole(role: UserRole): DataAccessScope[] {
  return [...ROLE_DEFINITIONS[role].scopes];
}

/**
 * Enforces strict least-privilege read-only permissions
 * (`only_request`, `read_orders`, `read_customers`, `read_returns`, `read_users`)
 * for merchant onboarding and standard account creation.
 * Store Managers, Fraud Analysts, and Customer Support Agents are explicitly exempt.
 */
export function enforceAccountCreationScopes(
  role: UserRole,
  requestedScopes?: unknown
):
  | { ok: true; scopes: DataAccessScope[]; enforcedReadOnly: boolean }
  | { ok: false; rejectedScopes: string[]; error: string } {
  if (isExemptOperationalRole(role)) {
    return {
      ok: true,
      scopes: getScopesForRole(role),
      enforcedReadOnly: false,
    };
  }

  // Non-exempt accounts (merchant_user / standard users) are strictly locked to the 5 read-only scopes
  if (requestedScopes === undefined || requestedScopes === null) {
    return {
      ok: true,
      scopes: [...ONBOARDING_READ_ONLY_SCOPES],
      enforcedReadOnly: true,
    };
  }

  if (!Array.isArray(requestedScopes)) {
    return {
      ok: false,
      rejectedScopes: [],
      error: 'Requested scopes must be an array of permitted read-only permissions.',
    };
  }

  const normalized = requestedScopes
    .map((s) => (typeof s === 'string' ? s.trim().toLowerCase() : String(s)))
    .filter(Boolean);

  const rejectedScopes = normalized.filter((s) => !isOnboardingReadOnlyScope(s));
  if (rejectedScopes.length > 0) {
    return {
      ok: false,
      rejectedScopes,
      error: `Blocked unauthorized scopes (${rejectedScopes.join(', ')}). Only read-only onboarding scopes are allowed: ${ONBOARDING_READ_ONLY_SCOPES.join(', ')}.`,
    };
  }

  const uniqueAllowed = Array.from(
    new Set(normalized.filter(isOnboardingReadOnlyScope))
  ) as OnboardingReadOnlyScope[];

  return {
    ok: true,
    scopes: uniqueAllowed.length > 0 ? uniqueAllowed : [...ONBOARDING_READ_ONLY_SCOPES],
    enforcedReadOnly: true,
  };
}

/**
 * Enforces strict read-only permissions during merchant onboarding regardless of caller role,
 * ensuring merchant integrations only receive:
 * `only_request`, `read_orders`, `read_customers`, `read_returns`, and `read_users`.
 */
export function enforceMerchantOnboardingScopes(
  requestedScopes?: unknown
):
  | { ok: true; scopes: OnboardingReadOnlyScope[] }
  | { ok: false; rejectedScopes: string[]; error: string } {
  const result = enforceAccountCreationScopes('merchant_user', requestedScopes);
  if (!result.ok) return result;
  return {
    ok: true,
    scopes: result.scopes as OnboardingReadOnlyScope[],
  };
}

// Only these two screens are limited to the Platform Administrator. Every other screen follows
// the permissions given to the user's role (see the matrix on the Access Control screen).
export const ADMIN_ONLY_VIEWS: readonly WorkspaceViewId[] = ['admin_panel', 'access_control'] as const;

/** Roles a Store Manager with "Manage team" may give to the people of their own shop. */
export const TEAM_ASSIGNABLE_ROLES: readonly UserRole[] = ['merchant_user', 'support_agent', 'fraud_analyst', 'auditor'];

/** Permissions that belong to the Platform Administrator alone. They can never be given to a role. */
export const ADMIN_ONLY_PERMISSIONS: ReadonlySet<RbacPermission> = new Set<RbacPermission>([
  'rbac:manage_users',
  'admin:panel',
]);

/** Permissions nobody holds, not even the administrator. Audit history cannot be cleared. */
export const NEVER_GRANTED_PERMISSIONS: ReadonlySet<RbacPermission> = new Set<RbacPermission>([
  'audit_logs:clear',
]);

/** Actions that change data. They need a fully verified (MFA) session. */
export const MUTATION_PERMISSIONS: ReadonlySet<RbacPermission> = new Set<RbacPermission>([
  'queue:override_decision',
  'queue:flag',
  'queue:remove',
  'queue:add_note',
  'queue:simulate_incoming',
  'tenants:manage',
  'email_reports:manage_templates',
  'audit_logs:clear',
  'events_hub:ingest',
  'evaluator:add_to_queue',
  'batch:execute',
  'integration:manage',
  'images:use',
  'rules:edit',
  'rbac:manage_users',
  'team:manage',
  'admin:panel',
]);

// ---- Editable role permissions (ROLE-07) ---------------------------------------------------
// The defaults above are used until the administrator saves a change. Saved changes are kept in
// the database; the server and the browser both load them into this table.
let rolePermissionOverrides: Partial<Record<UserRole, RbacPermission[]>> = {};

export function isEditablePermission(permission: RbacPermission): boolean {
  return !ADMIN_ONLY_PERMISSIONS.has(permission) && !NEVER_GRANTED_PERMISSIONS.has(permission);
}

export function getDefaultRolePermissions(role: UserRole): RbacPermission[] {
  return ROLE_DEFINITIONS[role].permissions.filter(isEditablePermission);
}

export function getRolePermissions(role: UserRole | null | undefined): RbacPermission[] {
  if (!role || !isValidRole(role)) return [];
  const saved = rolePermissionOverrides[role];
  return [...(saved ?? ROLE_DEFINITIONS[role].permissions)].filter(isEditablePermission);
}

export function getRolePermissionOverrides(): Partial<Record<UserRole, RbacPermission[]>> {
  return JSON.parse(JSON.stringify(rolePermissionOverrides));
}

/** Replaces the saved permissions. Unknown names and locked permissions are dropped. */
export function setRolePermissionOverrides(input: unknown): void {
  const known = new Set(PERMISSION_CATALOG.map((p) => p.id));
  const next: Partial<Record<UserRole, RbacPermission[]>> = {};
  if (input && typeof input === 'object') {
    for (const role of ALL_USER_ROLES) {
      const list = (input as Record<string, unknown>)[role];
      if (!Array.isArray(list)) continue;
      next[role] = Array.from(
        new Set(
          list.filter(
            (p): p is RbacPermission =>
              typeof p === 'string' && known.has(p as RbacPermission) && isEditablePermission(p as RbacPermission)
          )
        )
      );
    }
  }
  rolePermissionOverrides = next;
}

const VIEW_PERMISSION: Record<WorkspaceViewId, RbacPermission | null> = {
  queue: 'queue:view',
  risk_overview: 'risk_overview:view',
  merchants: 'tenants:view',
  email_reports: 'email_reports:view',
  audit_logs: 'audit_logs:view',
  events_hub: 'events_hub:view',
  abuse_refund: 'abuse_refund:view',
  evaluator: 'evaluator:view',
  batch: 'batch:execute',
  rest_api: 'rest_api:access',
  integration: 'integration:manage',
  connections: 'admin:panel',
  images: 'images:use',
  rules: 'rules:view',
  analytics_dashboard: 'analytics:view',
  access_control: 'rbac:manage_users', // Platform Administrator only
  team: 'team:manage', // Store Managers: the people of their own shop
  admin_panel: 'admin:panel',
};

export function isPlatformAdmin(user: AuthenticatedUser | null | undefined): boolean {
  return Boolean(user && user.isAdmin === true && user.status === 'active');
}

export function isAdminOnlyView(view: WorkspaceViewId): boolean {
  return (ADMIN_ONLY_VIEWS as readonly string[]).includes(view);
}

export function hasPermission(
  role: UserRole | null | undefined,
  permission: RbacPermission
): boolean {
  if (!role || !isValidRole(role)) return false;
  if (!isEditablePermission(permission)) return false;
  return getRolePermissions(role).includes(permission);
}

/** True when this signed-in user may do the action: the administrator, or a role that was given it. */
export function canPerformMutation(
  user: AuthenticatedUser | null | undefined,
  permission: RbacPermission
): boolean {
  if (!user || !isValidRole(user.role) || user.status !== 'active') return false;
  if (NEVER_GRANTED_PERMISSIONS.has(permission)) return false;
  if (isPlatformAdmin(user)) return true;
  return hasPermission(user.role, permission);
}

export function canAccessView(
  role: UserRole | null | undefined,
  view: WorkspaceViewId
): boolean {
  if (!role || !isValidRole(role)) return false;
  if (view === 'admin_panel') return false;
  const needed = VIEW_PERMISSION[view];
  return needed === null ? true : hasPermission(role, needed);
}

export function canAccessWorkspaceView(
  user: AuthenticatedUser | null | undefined,
  view: WorkspaceViewId
): boolean {
  if (!user || !isValidRole(user.role)) return false;
  if (isPlatformAdmin(user)) return true;
  return canAccessView(user.role, view);
}

export function getAllowedViews(role: UserRole): WorkspaceViewId[] {
  return (Object.keys(VIEW_PERMISSION) as WorkspaceViewId[]).filter((v) => canAccessView(role, v));
}

export function getAllowedWorkspaceViews(
  user: AuthenticatedUser | null | undefined
): WorkspaceViewId[] {
  if (!user || !isValidRole(user.role)) return [];
  if (isPlatformAdmin(user)) return Object.keys(VIEW_PERMISSION) as WorkspaceViewId[];
  return getAllowedViews(user.role);
}

export function normalizeUserId(raw: string): string {
  return raw.trim().toLowerCase();
}

export function userIdToSyntheticEmail(userId: string): string {
  const clean = normalizeUserId(userId);
  if (clean.includes('@')) return clean;
  return `${clean}@rbac.returns-fraud.app`;
}

export function validateRegistrationFields(input: {
  userId: string;
  displayName: string;
  role: unknown;
  storeId?: string;
  password: string;
  email?: string;
  requestedScopes?: unknown;
}):
  | {
      ok: true;
      normalizedUserId: string;
      cleanEmail: string;
      cleanDisplayName: string;
      cleanStoreId: string;
      role: UserRole;
      scopes: DataAccessScope[];
    }
  | { ok: false; error: string } {
  const normalizedUserId = normalizeUserId(input.userId ?? '');
  if (
    normalizedUserId.length < USER_ID_MIN_LEN ||
    normalizedUserId.length > USER_ID_MAX_LEN
  ) {
    return {
      ok: false,
      error: `User ID must be between ${USER_ID_MIN_LEN} and ${USER_ID_MAX_LEN} characters.`,
    };
  }
  if (!USER_ID_REGEX.test(normalizedUserId)) {
    return {
      ok: false,
      error: 'User ID may only contain letters, numbers, dots, underscores, or hyphens.',
    };
  }

  const cleanDisplayName = (input.displayName ?? '').trim();
  if (
    cleanDisplayName.length < DISPLAY_NAME_MIN_LEN ||
    cleanDisplayName.length > DISPLAY_NAME_MAX_LEN
  ) {
    return {
      ok: false,
      error: `Full name must be between ${DISPLAY_NAME_MIN_LEN} and ${DISPLAY_NAME_MAX_LEN} characters.`,
    };
  }

  if (!isValidRole(input.role)) {
    return {
      ok: false,
      error:
        'Select a valid role: Store Manager, Fraud Analyst, Customer Support Agent, or Merchant / Onboarding User.',
    };
  }

  const scopeCheck = enforceAccountCreationScopes(input.role, input.requestedScopes);
  if (!scopeCheck.ok) {
    return { ok: false, error: scopeCheck.error };
  }

  const cleanStoreId = (input.storeId ?? '').trim().toUpperCase();
  if (cleanStoreId.length > STORE_ID_MAX_LEN || !STORE_ID_REGEX.test(cleanStoreId)) {
    return {
      ok: false,
      error: 'Store ID may be up to 32 alphanumeric, underscore, or hyphen characters.',
    };
  }

  const password = input.password ?? '';
  if (password.length < PASSWORD_MIN_LEN || password.length > PASSWORD_MAX_LEN) {
    return {
      ok: false,
      error: `Password must be between ${PASSWORD_MIN_LEN} and ${PASSWORD_MAX_LEN} characters.`,
    };
  }

  const cleanEmail = normalizeEmail(input.email ?? '');
  if (!isValidEmail(cleanEmail)) {
    return { ok: false, error: 'Enter a valid email address.' };
  }

  return {
    ok: true,
    cleanEmail,
    normalizedUserId,
    cleanDisplayName,
    cleanStoreId,
    role: input.role,
    scopes: scopeCheck.scopes,
  };
}
