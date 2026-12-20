export type UserRole =
  | 'merchant_user'
  | 'store_manager'
  | 'fraud_analyst'
  | 'support_agent';

export type ExemptOperationalRole =
  | 'store_manager'
  | 'fraud_analyst'
  | 'support_agent';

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
] as const;

export const ALL_USER_ROLES: UserRole[] = [
  'store_manager',
  'fraud_analyst',
  'support_agent',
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
  | 'images'
  | 'rules'
  | 'analytics_dashboard'
  | 'access_control'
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
    | 'password_changed';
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
      'tenants:view',
      'tenants:manage',
      'email_reports:view',
      'audit_logs:view',
      'audit_logs:export_csv',
      'events_hub:view',
      'abuse_refund:view',
      'evaluator:view',
      'evaluator:add_to_queue',
      'images:use',
      'rules:view',
      'analytics:view',
      'rbac:manage_users',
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
      'tenants:view',
      'tenants:manage',
      'email_reports:view',
      'email_reports:manage_templates',
      'audit_logs:view',
      'audit_logs:export_csv',
      'audit_logs:clear',
      'events_hub:view',
      'events_hub:ingest',
      'abuse_refund:view',
      'evaluator:view',
      'evaluator:add_to_queue',
      'batch:execute',
      'rest_api:access',
      'integration:manage',
      'images:use',
      'rules:view',
      'rules:edit',
      'analytics:view',
      'rbac:manage_users',
      'admin:panel',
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
      'tenants:view',
      'evaluator:view',
      'images:use',
    ],
    allowedViews: ['queue', 'risk_overview', 'evaluator', 'images', 'access_control'],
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
      'tenants:view',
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
  { id: 'rules:view', group: 'Engineering & Policy', label: 'View scoring thresholds & signal weights' },
  { id: 'rules:edit', group: 'Engineering & Policy', label: 'Modify scoring thresholds & weights' },
  { id: 'analytics:view', group: 'Reporting & Audit', label: 'View admin platform usage analytics dashboard' },
  { id: 'tenants:view', group: 'Multi-Merchant Scale', label: 'View assigned merchant tenant profile & quota' },
  { id: 'tenants:manage', group: 'Multi-Merchant Scale', label: 'Provision merchants, rotate API keys & manage tenant quotas' },
  { id: 'rbac:manage_users', group: 'Access Control', label: 'Manage workspace team roles & account status' },
  { id: 'admin:panel', group: 'Administration', label: 'Access unified Platform Administrator control panel' },
];

export function isValidRole(value: unknown): value is UserRole {
  return (
    value === 'merchant_user' ||
    value === 'store_manager' ||
    value === 'fraud_analyst' ||
    value === 'support_agent'
  );
}

export function isExemptOperationalRole(
  role: UserRole | null | undefined
): role is ExemptOperationalRole {
  return (
    role === 'store_manager' ||
    role === 'fraud_analyst' ||
    role === 'support_agent'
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

export const ADMIN_ONLY_VIEWS: readonly WorkspaceViewId[] = [
  'admin_panel',
  'access_control',
  'rules',
  'merchants',
  'analytics_dashboard',
  'rest_api',
  'integration',
  'batch',
  'email_reports',
] as const;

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
  'admin:panel',
]);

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
  return ROLE_DEFINITIONS[role].permissions.includes(permission);
}

export function canPerformMutation(
  user: AuthenticatedUser | null | undefined,
  permission: RbacPermission
): boolean {
  if (!user || !isValidRole(user.role)) return false;
  if (MUTATION_PERMISSIONS.has(permission)) {
    return isPlatformAdmin(user);
  }
  return hasPermission(user.role, permission);
}

export function canAccessView(
  role: UserRole | null | undefined,
  view: WorkspaceViewId
): boolean {
  if (!role || !isValidRole(role)) return false;
  return ROLE_DEFINITIONS[role].allowedViews.includes(view);
}

export function canAccessWorkspaceView(
  user: AuthenticatedUser | null | undefined,
  view: WorkspaceViewId
): boolean {
  if (!user || !isValidRole(user.role)) return false;
  if (isAdminOnlyView(view)) {
    return isPlatformAdmin(user);
  }
  return canAccessView(user.role, view);
}

export function getAllowedViews(role: UserRole): WorkspaceViewId[] {
  return ROLE_DEFINITIONS[role].allowedViews;
}

export function getAllowedWorkspaceViews(
  user: AuthenticatedUser | null | undefined
): WorkspaceViewId[] {
  if (!user || !isValidRole(user.role)) return [];
  const base = ROLE_DEFINITIONS[user.role].allowedViews;
  if (isPlatformAdmin(user)) {
    return Array.from(new Set<WorkspaceViewId>([...base, 'admin_panel']));
  }
  return base.filter((v) => !isAdminOnlyView(v));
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
