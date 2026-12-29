import { useCallback, useEffect, useRef, useState } from 'react';
import { useFormErrors } from '../formErrors';
import { copyText } from '../copyText';
import type { FormEvent } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Lock,
  LogOut,
  Minus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Store,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  ALL_USER_ROLES,
  TEAM_ASSIGNABLE_ROLES,
  DISPLAY_NAME_MAX_LEN,
  MERCHANT_NAME_MAX_LEN,
  MUTATION_PERMISSIONS,
  ONBOARDING_READ_ONLY_SCOPES,
  PASSWORD_MIN_LEN,
  PERMISSION_CATALOG,
  ROLE_DEFINITIONS,
  SCOPE_METADATA,
  STORE_DOMAIN_MAX_LEN,
  STORE_ID_MAX_LEN,
  USER_ID_MAX_LEN,
  USER_ID_MIN_LEN,
  getRolePermissions,
  hasPermission,
  isExemptOperationalRole,
  validateRegistrationFields,
} from '../engine/rbac';
import { loadPermissionMatrix } from '../workspaceApi';
import type {
  AccountStatus,
  AuthenticatedUser,
  MerchantOnboardingRecord,
  OnboardingReadOnlyScope,
  RbacAuditRecord,
  UserRole,
} from '../engine/rbac';

import { QrCodeDisplay } from './QrCodeDisplay';
import { appendInteractionEvent } from '../hooks/useInteractionAnalytics';
import { useToast } from '../toast';

interface AccessControlViewProps {
  currentUser: AuthenticatedUser;
  authToken: string | null;
  onUserUpdated: (updated: AuthenticatedUser) => void;
  onSessionUpgraded?: (updated: AuthenticatedUser, upgradedToken: string) => void;
  onSignOut: () => void;
  /** "My Team": a Store Manager manages the people of their own shop only. */
  teamMode?: boolean;
}

interface SandboxRulesConfig {
  enforced: boolean;
  allowPolicyMutationsInSandbox: boolean;
  allowDestructiveDeletesInSandbox: boolean;
  allowExternalWebhooksInSandbox: boolean;
  requireMfaForConsoleMutations: boolean;
  blockProductionIdentifiersInSandbox: boolean;
  maxBatchSize: number;
  maxSingleReturnValueUsd: number;
}

interface SandboxViolationRecord {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  rule: string;
  reason: string;
  actor: string;
}

interface SandboxRulesSummary {
  rules: SandboxRulesConfig;
  totalViolationsBlocked: number;
  recentViolations: SandboxViolationRecord[];
}

const BLOCKED_WRITE_SCOPES = [
  'write_orders',
  'write_customers',
  'write_returns',
  'write_users',
] as const;

export function RoleBadge({ role }: { role: UserRole }) {
  const def = ROLE_DEFINITIONS[role];
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[11px] font-medium rounded-md border whitespace-nowrap ${def.badgeClass}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${def.dotClass}`} aria-hidden="true" />
      <span>{def.label}</span>
    </span>
  );
}

export function AccessControlView({
  currentUser,
  authToken,
  onUserUpdated,
  onSessionUpgraded,
  onSignOut,
  teamMode,
}: AccessControlViewProps) {
  const isTeam = Boolean(teamMode) && !currentUser.isAdmin && hasPermission(currentUser.role, 'team:manage');
  const canManageUsers =
    hasPermission(currentUser.role, 'rbac:manage_users') || Boolean(currentUser.isAdmin) || isTeam;
  /** Admin-only parts of this screen (permissions matrix, sandbox rules, audit trail). */
  const isAdminView = canManageUsers && !isTeam;
  const assignableRoles: readonly UserRole[] = isTeam ? TEAM_ASSIGNABLE_ROLES : ALL_USER_ROLES;
  /** Can this signed-in person act on that account? A Store Manager: own shop, never admins or Store Managers. */
  const canActOn = (u: AuthenticatedUser): boolean =>
    !isTeam ||
    (!u.isAdmin &&
      u.userId !== currentUser.userId &&
      (u.storeId || '').toLowerCase() === (currentUser.storeId || '').toLowerCase() &&
      TEAM_ASSIGNABLE_ROLES.includes(u.role));

  const [users, setUsers] = useState<AuthenticatedUser[]>([currentUser]);
  const [onboardings, setOnboardings] = useState<MerchantOnboardingRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<RbacAuditRecord[]>([]);
  // Administrator: search the full history and load older pages.
  const [auditQuery, setAuditQuery] = useState('');
  const [auditNextBefore, setAuditNextBefore] = useState<number | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRoot = useRef<HTMLDivElement | null>(null);
  useFormErrors(formRoot, error);
  const [feedback, setFeedback] = useState<string | null>(null);
  useToast(feedback, 'success');

  // Inline create team member form (for Store Managers & Fraud Analysts)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newUserId, setNewUserId] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('merchant_user');
  const [newStoreId, setNewStoreId] = useState(() => (teamMode ? currentUser.storeId || '' : ''));
  const [creating, setCreating] = useState(false);

  // Merchant Onboarding form (enforces only_request, read_orders, read_customers, read_returns, read_users)
  const [merchantName, setMerchantName] = useState('');
  const [storeDomain, setStoreDomain] = useState('');
  const [platform, setPlatform] = useState<MerchantOnboardingRecord['platform']>('shopify');
  const [selectedScopes, setSelectedScopes] = useState<OnboardingReadOnlyScope[]>([
    ...ONBOARDING_READ_ONLY_SCOPES,
  ]);
  const [onboardingBusy, setOnboardingBusy] = useState(false);

  // Invitations (the only way to add staff)
  type InviteRow = {
    id: string;
    email: string;
    role: UserRole;
    storeId: string;
    displayName: string;
    expiresAt: string;
    status: 'pending' | 'used' | 'revoked' | 'expired';
  };
  const [invitations, setInvitations] = useState<InviteRow[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [mailConfigured, setMailConfigured] = useState(true);
  const [shownLink, setShownLink] = useState<string | null>(null);
  // Real shops (for the shop dropdowns) and the editable permission matrix
  const [shops, setShops] = useState<Array<{ merchantId: string; name: string }>>([]);
  const [shopChoice, setShopChoice] = useState<Record<string, string>>({});
  const [, setMatrixTick] = useState(0);
  const [matrixLocked, setMatrixLocked] = useState<string[]>(['rbac:manage_users', 'admin:panel', 'audit_logs:clear']);
  const [savingPerm, setSavingPerm] = useState(false);
  const [verifyingUserId, setVerifyingUserId] = useState<string | null>(null);

  // MFA & Sandbox Rules Enforcement state
  const [sandboxSummary, setSandboxSummary] = useState<SandboxRulesSummary | null>(null);
  const [savingSandboxRules, setSavingSandboxRules] = useState(false);
  const canEditSandboxRules =
    hasPermission(currentUser.role, 'rules:edit') &&
    Boolean(authToken) &&
    currentUser.mfaVerified === true;

  // Google Authenticator phone pairing state
  const [phoneSetup, setPhoneSetup] = useState<{
    secret: string;
    otpauth_uri: string;
    issuer: string;
    account_name: string;
  } | null>(null);
  const [loadingPhoneSetup, setLoadingPhoneSetup] = useState(false);
  const [phoneCode, setPhoneCode] = useState('');
  const [confirmingPhone, setConfirmingPhone] = useState(false);
  const [issuedRecoveryCodes, setIssuedRecoveryCodes] = useState<string[] | null>(null);
  const [copiedPhoneField, setCopiedPhoneField] = useState<'secret' | 'recovery' | null>(null);
  useToast(copiedPhoneField ? 'Copied to clipboard' : null, 'success');

  const searchAudit = useCallback(
    async (more: boolean) => {
      if (!authToken) return;
      setAuditBusy(true);
      try {
        const params = new URLSearchParams({ limit: '50' });
        if (auditQuery.trim()) params.set('q', auditQuery.trim());
        if (more && auditNextBefore) params.set('before', String(auditNextBefore));
        const res = await fetch(`/api/auth/audit?${params.toString()}`, {
          headers: { Authorization: `Bearer ${authToken}`, 'X-Requested-With': 'ReturnsFraudConsole' },
        });
        const data = (await res.json().catch(() => ({}))) as { events?: RbacAuditRecord[]; next_before?: number | null; error?: string };
        if (!res.ok) throw new Error(data.error ?? 'Could not load the audit history.');
        const page = Array.isArray(data.events) ? data.events : [];
        setAuditEvents((prev) => (more ? [...prev, ...page.filter((e) => !prev.some((p) => p.eventId === e.eventId))] : page));
        setAuditNextBefore(typeof data.next_before === 'number' ? data.next_before : null);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load the audit history.');
      } finally {
        setAuditBusy(false);
      }
    },
    [authToken, auditQuery, auditNextBefore]
  );

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mergedUsers = new Map<string, AuthenticatedUser>();
      const mergedMerchants = new Map<string, MerchantOnboardingRecord>();
      const mergedAudits = new Map<string, RbacAuditRecord>();

      if (authToken) {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        };
        const [usersRes, onboardRes, auditRes, verifyStatusRes, invitesRes] = await Promise.all([
          fetch('/api/auth/users', { headers }),
          fetch('/api/onboarding/merchants', { headers }),
          fetch('/api/auth/audit?limit=50', { headers }),
          fetch('/api/auth/verification-status', { headers }),
          canManageUsers ? fetch('/api/auth/invitations', { headers }) : Promise.resolve(null),
        ]);
        if (invitesRes && invitesRes.ok) {
          const data = (await invitesRes.json()) as { invitations?: InviteRow[]; mail_configured?: boolean };
          setInvitations(Array.isArray(data.invitations) ? data.invitations : []);
          setMailConfigured(data.mail_configured !== false);
        }
        if (usersRes.ok) {
          const data = (await usersRes.json()) as { users?: AuthenticatedUser[] };
          if (Array.isArray(data.users)) {
            for (const u of data.users) mergedUsers.set(u.userId, u);
          }
        }
        if (onboardRes.ok) {
          const data = (await onboardRes.json()) as {
            merchants?: MerchantOnboardingRecord[];
          };
          if (Array.isArray(data.merchants)) {
            for (const m of data.merchants) mergedMerchants.set(m.onboardingId, m);
          }
        }
        if (auditRes.ok) {
          const data = (await auditRes.json()) as { events?: RbacAuditRecord[]; next_before?: number | null };
          if (Array.isArray(data.events)) {
            for (const a of data.events) mergedAudits.set(a.eventId, a);
          }
          setAuditNextBefore(typeof data.next_before === 'number' ? data.next_before : null);
        }
        if (verifyStatusRes.ok) {
          const data = (await verifyStatusRes.json()) as {
            ok?: boolean;
            sandbox_rules?: SandboxRulesSummary;
          };
          if (data.ok && data.sandbox_rules) {
            setSandboxSummary(data.sandbox_rules);
          }
        }
      }

      // The sandbox rules come from the API, so they go through the console with the signed-in session.
      const sandboxRes = await fetch('/api/console/try', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
          ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
        },
        body: JSON.stringify({ method: 'GET', path: '/api/v1/sandbox-rules', sourceHeader: 'access-control' }),
      }).catch(() => null);
      if (sandboxRes && sandboxRes.ok) {
        const sData = (await sandboxRes.json().catch(() => null)) as
          | ({ ok?: boolean } & Partial<SandboxRulesSummary>)
          | null;
        if (sData?.rules) {
          setSandboxSummary({
            rules: sData.rules,
            totalViolationsBlocked: sData.totalViolationsBlocked ?? 0,
            recentViolations: Array.isArray(sData.recentViolations) ? sData.recentViolations : [],
          });
        }
      }

      const finalUsers = Array.from(mergedUsers.values()).sort((a, b) =>
        b.createdAt.localeCompare(a.createdAt)
      );
      setUsers(finalUsers.length > 0 ? finalUsers : [currentUser]);
      setOnboardings(
        Array.from(mergedMerchants.values()).sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt)
        )
      );
      setAuditEvents(
        Array.from(mergedAudits.values()).sort((a, b) =>
          b.createdAt.localeCompare(a.createdAt)
        )
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load workspace accounts.');
    } finally {
      setLoading(false);
    }
  }, [authToken, currentUser]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    if (!authToken) return;
    void (async () => {
      if (canManageUsers) {
        try {
          const res = await fetch('/api/tenants', { headers: authedHeaders() });
          const data = (await res.json().catch(() => ({}))) as {
            tenants?: Array<{ merchantId: string; name: string }>;
          };
          if (res.ok && Array.isArray(data.tenants)) {
            setShops(data.tenants.map((t) => ({ merchantId: t.merchantId, name: t.name })));
          }
        } catch {
          // The dropdown stays empty; the server still refuses unknown shops.
        }
      }
      const matrix = await loadPermissionMatrix();
      if (matrix) {
        setMatrixLocked(matrix.locked);
        setMatrixTick((n) => n + 1);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authToken, canManageUsers]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const handleUpdateUser = async (
    target: AuthenticatedUser,
    nextRole: UserRole,
    nextStatus: AccountStatus,
    nextStoreId?: string
  ) => {
    if (!canManageUsers) return;
    setError(null);
    try {
      if (authToken) {
        const res = await fetch(
          `/api/auth/users/${encodeURIComponent(target.userId)}/role`,
          {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
              'X-Requested-With': 'ReturnsFraudConsole',
            },
            body: JSON.stringify({
              role: nextRole,
              status: nextStatus,
              ...(nextStoreId !== undefined ? { storeId: nextStoreId } : {}),
            }),
          }
        );
        const data = (await res.json()) as {
          ok?: boolean;
          user?: AuthenticatedUser;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.user) {
          setError(data.error ?? 'Failed to update role.');
          return;
        }
        setUsers((prev) => prev.map((u) => (u.userId === target.userId ? data.user! : u)));
        if (target.userId === currentUser.userId) {
          onUserUpdated(data.user);
        }
        setFeedback(
          nextStoreId !== undefined
            ? `Linked ${target.userId} to shop "${nextStoreId || 'none'}".`
            : `Updated ${target.userId} to ${ROLE_DEFINITIONS[nextRole].label}.`
        );
        void loadDirectory();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update team account.');
    }
  };

  const handleVerifyAccount = async (
    target: AuthenticatedUser,
    decision: 'approve' | 'reject'
  ) => {
    if (!canManageUsers || !authToken || verifyingUserId) return;
    setError(null);
    const chosenShop = shopChoice[target.userId] ?? target.storeId ?? '';
    if (decision === 'approve' && target.role === 'merchant_user' && !chosenShop) {
      setError('Choose the shop for this merchant user before approving.');
      return;
    }
    setVerifyingUserId(target.userId);
    try {
      const res = await fetch(
        `/api/auth/users/${encodeURIComponent(target.userId)}/verify`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'X-Requested-With': 'ReturnsFraudConsole',
          },
          body: JSON.stringify({ decision, ...(decision === 'approve' ? { storeId: chosenShop } : {}) }),
        }
      );
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        user?: AuthenticatedUser;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.user) {
        setError(data.error ?? 'Unable to update verification status.');
        return;
      }
      setUsers((prev) => prev.map((u) => (u.userId === target.userId ? data.user! : u)));
      setFeedback(
        decision === 'approve'
          ? `Verified account "${target.userId}". They can now sign in.`
          : `Rejected verification for "${target.userId}".`
      );
      void loadDirectory();
    } catch {
      setError('Network error while verifying account.');
    } finally {
      setVerifyingUserId(null);
    }
  };

  const handleUpdateSandboxRule = async (patch: Partial<SandboxRulesConfig>) => {
    if (!canEditSandboxRules || !authToken || savingSandboxRules) return;
    setError(null);
    setSavingSandboxRules(true);
    try {
      const res = await fetch('/api/v1/sandbox-rules', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify(patch),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        rules?: SandboxRulesConfig;
        totalViolationsBlocked?: number;
        recentViolations?: SandboxViolationRecord[];
        error?: string | { message?: string };
      };
      if (!res.ok || !data.ok || !data.rules) {
        const msg =
          typeof data.error === 'string'
            ? data.error
            : data.error?.message || 'Unable to update sandbox rules.';
        setError(msg);
        return;
      }
      setSandboxSummary({
        rules: data.rules,
        totalViolationsBlocked: data.totalViolationsBlocked ?? 0,
        recentViolations: Array.isArray(data.recentViolations) ? data.recentViolations : [],
      });
      appendInteractionEvent({
        category: 'config_change',
        action: 'sandbox_rules_updated',
        label: `Updated Sandbox Rules (${Object.keys(patch).join(', ')})`,
        view: 'access_control',
        actorUserId: currentUser.userId,
        actorRole: currentUser.role,
      });
      setFeedback('Updated enforced Sandbox Rules policy.');
      void loadDirectory();
    } catch {
      setError('Network error updating sandbox rules.');
    } finally {
      setSavingSandboxRules(false);
    }
  };

  const handleStartPhoneAuthenticatorSetup = async () => {
    if (!authToken || loadingPhoneSetup) return;
    setError(null);
    setIssuedRecoveryCodes(null);
    setPhoneCode('');
    setLoadingPhoneSetup(true);
    try {
      const res = await fetch('/api/auth/mfa/enroll', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        secret?: string;
        otpauth_uri?: string;
        issuer?: string;
        account_name?: string;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.secret || !data.otpauth_uri) {
        setError(data.error ?? 'Unable to generate Google Authenticator QR code.');
        return;
      }
      setPhoneSetup({
        secret: data.secret,
        otpauth_uri: data.otpauth_uri,
        issuer: data.issuer ?? 'Tudu',
        account_name: currentUser.userId,
      });
    } catch {
      setError('Network error starting Google Authenticator setup.');
    } finally {
      setLoadingPhoneSetup(false);
    }
  };

  const handleConfirmPhoneAuthenticator = async (e: FormEvent) => {
    e.preventDefault();
    if (!authToken || !phoneSetup || confirmingPhone) return;
    const trimmed = phoneCode.trim();
    if (!trimmed) {
      setError('Enter the 6-digit code from Google Authenticator on your phone.');
      return;
    }
    setError(null);
    setConfirmingPhone(true);
    try {
      const res = await fetch('/api/auth/mfa/confirm', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({ code: trimmed }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: AuthenticatedUser;
        recovery_codes?: string[];
        mfa_verified?: boolean;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.token || !data.user || !data.mfa_verified) {
        setError(data.error ?? 'Invalid 6-digit Google Authenticator code.');
        return;
      }
      const verifiedUser: AuthenticatedUser = {
        ...currentUser,
        ...data.user,
        mfaEnabled: true,
        mfaVerified: true,
      };
      if (onSessionUpgraded) {
        onSessionUpgraded(verifiedUser, data.token);
      } else {
        onUserUpdated(verifiedUser);
      }
      setPhoneSetup(null);
      setPhoneCode('');
      setIssuedRecoveryCodes(Array.isArray(data.recovery_codes) ? data.recovery_codes : null);
      setFeedback('Google Authenticator is now active on your phone.');
    } catch {
      setError('Network error confirming Google Authenticator.');
    } finally {
      setConfirmingPhone(false);
    }
  };

  const handleCopyPhoneText = async (field: 'secret' | 'recovery', text: string) => {
    if (await copyText(text, { silent: true })) {
      setCopiedPhoneField(field);
      window.setTimeout(() => setCopiedPhoneField(null), 2000);
    }
  };

  const savePermissions = async (role: UserRole, permissions: string[]) => {
    if (!authToken || savingPerm) return;
    setSavingPerm(true);
    setError(null);
    try {
      const res = await fetch(`/api/auth/permissions/${encodeURIComponent(role)}`, {
        method: 'PUT',
        headers: authedHeaders(),
        body: JSON.stringify({ permissions }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Unable to save the permission change.');
        return;
      }
      await loadPermissionMatrix();
      window.dispatchEvent(new Event('rbac-permissions-changed'));
      setMatrixTick((n) => n + 1);
      setFeedback(`Saved permissions for ${ROLE_DEFINITIONS[role].label}. They apply from the next request.`);
      void loadDirectory();
    } catch {
      setError('Network error saving the permission change.');
    } finally {
      setSavingPerm(false);
    }
  };

  const handleTogglePermission = (role: UserRole, permission: string, allowed: boolean) => {
    const current: string[] = getRolePermissions(role);
    const next = allowed ? Array.from(new Set([...current, permission])) : current.filter((p) => p !== permission);
    void savePermissions(role, next);
  };

  const handleResetRolePermissions = async (role: UserRole) => {
    if (!authToken || savingPerm) return;
    setSavingPerm(true);
    try {
      const res = await fetch(`/api/auth/permissions/${encodeURIComponent(role)}/reset`, {
        method: 'POST',
        headers: authedHeaders(),
      });
      if (!res.ok) {
        setError('Unable to reset the permissions.');
        return;
      }
      await loadPermissionMatrix();
      window.dispatchEvent(new Event('rbac-permissions-changed'));
      setMatrixTick((n) => n + 1);
      setFeedback(`${ROLE_DEFINITIONS[role].label} permissions are back to the defaults.`);
    } finally {
      setSavingPerm(false);
    }
  };

  const authedHeaders = (): Record<string, string> => ({
    'Content-Type': 'application/json',
    Authorization: `Bearer ${authToken ?? ''}`,
    'X-Requested-With': 'ReturnsFraudConsole',
  });

  const handleCreateInvitation = async (e: FormEvent) => {
    e.preventDefault();
    if (creating || !authToken) return;
    setError(null);
    setShownLink(null);
    setCreating(true);
    try {
      const res = await fetch('/api/auth/invitations', {
        method: 'POST',
        headers: authedHeaders(),
        body: JSON.stringify({
          email: inviteEmail,
          userId: newUserId,
          role: newRole,
          storeId: newStoreId,
          displayName: newDisplayName,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        emailed?: boolean;
        link?: string | null;
        error?: string;
      };
      if (!res.ok || !data.ok) {
        setError(data.error ?? 'Unable to create the invitation.');
        return;
      }
      setInviteEmail('');
      setNewUserId('');
      setNewDisplayName('');
      if (data.emailed) {
        setFeedback('Invitation emailed. The link works once and expires in 72 hours.');
      } else {
        setFeedback('Email sending is not set up, so copy this one-time link and send it yourself.');
        setShownLink(data.link ?? null);
      }
      void loadDirectory();
    } catch {
      setError('Network error creating the invitation.');
    } finally {
      setCreating(false);
    }
  };

  const handleCancelInvitation = async (id: string) => {
    if (!authToken) return;
    const res = await fetch(`/api/auth/invitations/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authedHeaders(),
    });
    if (!res.ok) setError('Unable to cancel the invitation.');
    void loadDirectory();
  };

  const handleResetPassword = async (u: AuthenticatedUser) => {
    if (!authToken) return;
    setError(null);
    setShownLink(null);
    const res = await fetch(`/api/auth/users/${encodeURIComponent(u.userId)}/password-reset`, {
      method: 'POST',
      headers: authedHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      emailed?: boolean;
      link?: string | null;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      setError(data.error ?? 'Unable to start the password reset.');
      return;
    }
    // The link is always shown so the administrator or shop owner can send it to the user themselves.
    setFeedback(
      data.emailed
        ? `Reset link also emailed to ${u.userId}. Copy it below to send it another way. It works once, for 30 minutes.`
        : `Copy this one-time link and send it to ${u.userId}. It works once, for 30 minutes.`
    );
    const link = data.link ?? null;
    setShownLink(link && link.startsWith('/') ? `${window.location.origin}${link}` : link);
  };

  // FUNC-01: edit name and email (the user ID never changes), and delete test accounts.
  const [editing, setEditing] = useState<AuthenticatedUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editEmail, setEditEmail] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  const openEdit = (u: AuthenticatedUser) => {
    setEditing(u);
    setEditName(u.displayName);
    setEditEmail(u.email ?? '');
  };

  const handleSaveEdit = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing || !authToken || savingEdit) return;
    setSavingEdit(true);
    setError(null);
    const res = await fetch(`/api/auth/users/${encodeURIComponent(editing.userId)}`, {
      method: 'PATCH',
      headers: authedHeaders(),
      body: JSON.stringify({ displayName: editName, ...(editEmail.trim() ? { email: editEmail } : {}) }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; user?: AuthenticatedUser; error?: string };
    setSavingEdit(false);
    if (!res.ok || !data.ok || !data.user) {
      setError(data.error ?? 'Unable to save the changes.');
      return;
    }
    setUsers((prev) => prev.map((x) => (x.userId === editing.userId ? data.user! : x)));
    setFeedback(`Saved changes for ${editing.userId}. The change is recorded in the audit trail.`);
    setEditing(null);
    void loadDirectory();
  };

  const handleDeleteUser = async (u: AuthenticatedUser) => {
    if (!authToken) return;
    const typed = window.prompt(
      `Delete test account ${u.userId}? This cannot be undone. Only deactivated accounts with no activity can be deleted.\n\nType the user ID to confirm:`
    );
    if (typed === null) return;
    setError(null);
    const res = await fetch(`/api/auth/users/${encodeURIComponent(u.userId)}`, {
      method: 'DELETE',
      headers: authedHeaders(),
      body: JSON.stringify({ confirm: typed.trim() }),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      setError(data.error ?? 'Unable to delete the account.');
      return;
    }
    setUsers((prev) => prev.filter((x) => x.userId !== u.userId));
    setFeedback(`Deleted test account ${u.userId}.`);
    void loadDirectory();
  };

  const handleSignOutUser = async (u: AuthenticatedUser) => {
    if (!authToken) return;
    if (!window.confirm(`Sign ${u.userId} out of every device now? They can sign in again.`)) return;
    setError(null);
    const res = await fetch(`/api/auth/users/${encodeURIComponent(u.userId)}/sign-out`, {
      method: 'POST',
      headers: authedHeaders(),
    });
    const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
    if (!res.ok || !data.ok) {
      setError(data.error ?? 'Unable to sign the user out.');
      return;
    }
    setFeedback(`${u.userId} was signed out of all sessions.`);
  };

  const toggleOnboardingScope = (scope: OnboardingReadOnlyScope) => {
    setSelectedScopes((prev) => {
      if (prev.includes(scope)) {
        if (prev.length === 1) return prev; // Keep at least one read-only scope
        return prev.filter((s) => s !== scope);
      }
      return [...prev, scope];
    });
  };

  const handleOnboardMerchant = async (e: FormEvent) => {
    e.preventDefault();
    if (onboardingBusy) return;
    setError(null);
    if (!authToken) {
      setError('A backend-verified Merchant Admin session is required to onboard merchants.');
      return;
    }
    setOnboardingBusy(true);
    try {
      // Mandatory backend verification for Merchant Admin onboarding
      const res = await fetch('/api/onboarding/merchants', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({
          merchantName,
          storeDomain,
          platform,
          requestedScopes: selectedScopes,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        onboarding?: MerchantOnboardingRecord;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.onboarding) {
        setError(data.error ?? 'Backend verification rejected merchant onboarding.');
        return;
      }

      setMerchantName('');
      setStoreDomain('');
      setFeedback(
        `Backend-verified onboarding for "${data.onboarding.merchantName}" with enforced read-only scopes (${data.onboarding.scopes.join(', ')}).`
      );
      void loadDirectory();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to onboard merchant.');
    } finally {
      setOnboardingBusy(false);
    }
  };

  const currentRoleDef = ROLE_DEFINITIONS[currentUser.role];

  return (
    <div ref={formRoot} className="space-y-6">
      {!isTeam && (<>
      {/* Active Session Summary Strip */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-lg font-semibold text-white">
                {currentUser.displayName}
              </h2>
              <RoleBadge role={currentUser.role} />
              {currentUser.storeId && (
                <span className="px-2 py-0.5 text-[11px] font-mono text-neutral-300 bg-black border border-neutral-800 rounded-md">
                  {currentUser.storeId}
                </span>
              )}
            </div>
            <p className="text-xs text-neutral-400">
              User ID:{' '}
              <span className="font-mono text-neutral-200">{currentUser.userId}</span>
              {' · '}
              Auth:{' '}
              <span className="text-neutral-200">
                {currentUser.authSource === 'google'
                  ? 'Google SSO'
                  : 'User ID & Password (scrypt)'}
              </span>
              {' · '}
              <span>
                {currentRoleDef.exemptFromOnboardingLock
                  ? 'Exempt Operational Role'
                  : 'Read-Only Onboarding Lock Active'}
              </span>
            </p>
          </div>

          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => void loadDirectory()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 h-9 px-3 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              onClick={onSignOut}
              className="inline-flex items-center gap-1.5 h-9 px-3.5 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer transition-colors"
            >
              <LogOut size={13} aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>

        <div className="pt-3 border-t border-neutral-800/80 flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="text-neutral-500 mr-1">Granted Scopes:</span>
          {currentUser.scopes.map((scope) => (
            <span
              key={scope}
              className="px-2 py-0.5 rounded-xs font-mono bg-black border border-neutral-800 text-neutral-200"
            >
              {scope}
            </span>
          ))}
        </div>
      </section>

      </>)}

      {error && (
        <div
          role="alert"
          className="p-3.5 rounded-md bg-red-950/40 border border-red-500/40 flex items-center gap-2 text-xs text-red-200"
        >
          <AlertCircle size={14} className="text-red-400 shrink-0" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {feedback && (
        <div
          role="status"
          className="p-3.5 rounded-md bg-emerald-950/40 border border-emerald-500/40 flex items-center gap-2 text-xs text-emerald-200"
        >
          <CheckCircle2 size={14} className="text-emerald-400 shrink-0" aria-hidden="true" />
          <span>{feedback}</span>
        </div>
      )}

      {!isTeam && (<>
      {/* MFA & Sandbox Rules Enforcement Posture */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck size={15} className="text-neutral-300" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-white">
                MFA &amp; Sandbox Rules Enforcement
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              Time-based two-factor verification protects operator sessions while server-side
              sandbox rules block unverified mutations, destructive deletes, and production
              credentials.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono rounded-md border whitespace-nowrap ${
                currentUser.mfaVerified
                  ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                  : 'text-amber-300 bg-amber-500/10 border-amber-500/30'
              }`}
            >
              <Lock size={11} aria-hidden="true" />
              <span>{currentUser.mfaVerified ? 'MFA Verified' : 'MFA Pending'}</span>
            </span>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono rounded-md border text-neutral-200 bg-black border-neutral-800 whitespace-nowrap tabular-nums">
              <span>Blocked Violations: {sandboxSummary?.totalViolationsBlocked ?? 0}</span>
            </span>
            {authToken && (
              <button
                type="button"
                disabled={loadingPhoneSetup}
                onClick={() => {
                  if (phoneSetup) {
                    setPhoneSetup(null);
                    setPhoneCode('');
                  } else {
                    void handleStartPhoneAuthenticatorSetup();
                  }
                }}
                className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
              >
                <Smartphone size={13} aria-hidden="true" />
                <span>
                  {loadingPhoneSetup
                    ? 'Preparing QR...'
                    : phoneSetup
                      ? 'Close QR Setup'
                      : currentUser.mfaEnabled
                        ? 'Pair Google Authenticator'
                        : 'Activate Google Authenticator'}
                </span>
              </button>
            )}
          </div>
        </div>

        {/* Interactive Google Authenticator Phone Pairing Drawer */}
        {phoneSetup && (
          <div className="p-5 border-b border-neutral-800 bg-black/60">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-5 items-center">
              <div className="md:col-span-4 flex flex-col items-center gap-2">
                <QrCodeDisplay
                  value={phoneSetup.otpauth_uri}
                  label={`Google Authenticator QR code for ${phoneSetup.account_name}`}
                  size={184}
                />
                <span className="text-[11px] font-mono text-neutral-500">
                  {phoneSetup.issuer} · {phoneSetup.account_name}
                </span>
              </div>

              <div className="md:col-span-8 space-y-3">
                <div>
                  <h4 className="font-display text-sm font-semibold text-white">
                    Scan with Google Authenticator on Your Phone
                  </h4>
                  <ol className="mt-1.5 text-xs text-neutral-400 space-y-1 list-decimal list-inside">
                    <li>
                      Open <span className="text-neutral-200">Google Authenticator</span> on iPhone
                      or Android.
                    </li>
                    <li>
                      Tap <span className="text-neutral-200">+</span> →{' '}
                      <span className="text-neutral-200">Scan a QR code</span> (or{' '}
                      <span className="text-neutral-200">Enter a setup key</span> manually).
                    </li>
                    <li>Enter the 6-digit code shown on your phone to complete activation.</li>
                  </ol>
                </div>

                <div className="flex items-center justify-between gap-2 px-3 py-2 bg-black border border-neutral-800 rounded-md">
                  <div className="min-w-0">
                    <div className="text-[10px] font-mono text-neutral-500">
                      Manual Setup Key (Base32)
                    </div>
                    <code className="text-xs font-mono text-white break-all">
                      {phoneSetup.secret}
                    </code>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleCopyPhoneText('secret', phoneSetup.secret)}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium text-neutral-200 bg-neutral-900 border border-neutral-800 rounded-sm hover:border-neutral-600 cursor-pointer shrink-0"
                  >
                    {copiedPhoneField === 'secret' ? <Check size={12} /> : <Copy size={12} />}
                    <span>{copiedPhoneField === 'secret' ? 'Copied' : 'Copy Key'}</span>
                  </button>
                </div>

                <form
                  onSubmit={handleConfirmPhoneAuthenticator}
                  className="flex flex-wrap items-end gap-2.5"
                >
                  <div className="w-44">
                    <label
                      htmlFor="ac-phone-totp-code"
                      className="block text-[11px] font-medium text-neutral-400 mb-1"
                    >
                      6-Digit Phone Code
                    </label>
                    <input
                      id="ac-phone-totp-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      required
                      maxLength={6}
                      placeholder="000000"
                      value={phoneCode}
                      onChange={(e) => setPhoneCode(e.target.value)}
                      className="w-full h-9 px-3 text-sm font-mono tracking-widest text-center bg-black border border-neutral-800 rounded-md text-white placeholder:text-neutral-600 focus:border-neutral-400 focus:outline-none tabular-nums"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={confirmingPhone}
                    className="h-9 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
                  >
                    {confirmingPhone ? 'Activating...' : 'Confirm & Activate'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPhoneSetup(null);
                      setPhoneCode('');
                    }}
                    className="h-9 px-3 text-xs font-medium text-neutral-400 hover:text-white cursor-pointer"
                  >
                    Cancel
                  </button>
                </form>
              </div>
            </div>
          </div>
        )}

        {issuedRecoveryCodes && issuedRecoveryCodes.length > 0 && (
          <div className="p-5 border-b border-neutral-800 bg-emerald-950/20 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-display text-xs font-semibold text-emerald-300">
                  Google Authenticator Activated — Save Your 6 Recovery Codes
                </h4>
                <p className="text-[11px] text-neutral-400">
                  Shown once. Store these securely in case you lose access to your phone.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    void handleCopyPhoneText('recovery', issuedRecoveryCodes.join('\n'))
                  }
                  className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 cursor-pointer"
                >
                  {copiedPhoneField === 'recovery' ? <Check size={12} /> : <Copy size={12} />}
                  <span>{copiedPhoneField === 'recovery' ? 'Copied' : 'Copy Codes'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setIssuedRecoveryCodes(null)}
                  className="h-8 px-3 text-xs font-medium text-neutral-400 hover:text-white cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-6 gap-2 font-mono text-xs text-neutral-100 tabular-nums">
              {issuedRecoveryCodes.map((rc) => (
                <div
                  key={rc}
                  className="px-2 py-1.5 bg-black border border-neutral-800 rounded-xs text-center"
                >
                  {rc}
                </div>
              ))}
            </div>
          </div>
        )}

        {sandboxSummary && (
          <div className="p-5 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
              {/* Locked Fail-Closed Guardrails */}
              <div className="p-3.5 bg-black border border-neutral-800 rounded-md flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-white">
                    MFA on Console Mutations
                  </div>
                  <div className="text-[11px] text-neutral-500">
                    All write calls through the console require an MFA-verified session.
                  </div>
                </div>
                <span className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border text-emerald-300 bg-emerald-500/10 border-emerald-500/30 shrink-0">
                  Locked ON
                </span>
              </div>

              <div className="p-3.5 bg-black border border-neutral-800 rounded-md flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-white">
                    Block Production Identifiers
                  </div>
                  <div className="text-[11px] text-neutral-500">
                    Rejects production headers and live key prefixes inside sandbox mode.
                  </div>
                </div>
                <span className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border text-emerald-300 bg-emerald-500/10 border-emerald-500/30 shrink-0">
                  Locked ON
                </span>
              </div>

              <div className="p-3.5 bg-black border border-neutral-800 rounded-md flex items-start justify-between gap-3">
                <div className="space-y-0.5">
                  <div className="text-xs font-medium text-white">
                    Sandbox Ceilings
                  </div>
                  <div className="text-[11px] font-mono text-neutral-400 tabular-nums">
                    Batch ≤ {sandboxSummary.rules.maxBatchSize} · Value ≤ $
                    {sandboxSummary.rules.maxSingleReturnValueUsd.toLocaleString()}
                  </div>
                </div>
                <span className="px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border text-neutral-300 bg-neutral-900 border-neutral-700 shrink-0">
                  Enforced
                </span>
              </div>

              {/* Configurable Sandbox Rules (Fraud Analysts with MFA) */}
              {(
                [
                  {
                    key: 'allowPolicyMutationsInSandbox',
                    label: 'Block Sandbox Policy Mutations',
                    desc: 'Require MFA or live API key to edit scoring or rate-limit policies.',
                    blocked: !sandboxSummary.rules.allowPolicyMutationsInSandbox,
                  },
                  {
                    key: 'allowDestructiveDeletesInSandbox',
                    label: 'Block Destructive Deletes',
                    desc: 'Prevent unauthenticated clearing of decisions, events, or delivery logs.',
                    blocked: !sandboxSummary.rules.allowDestructiveDeletesInSandbox,
                  },
                  {
                    key: 'allowExternalWebhooksInSandbox',
                    label: 'Block Outbound Alert Webhooks',
                    desc: 'Require MFA verification to configure or dispatch alert webhooks.',
                    blocked: !sandboxSummary.rules.allowExternalWebhooksInSandbox,
                  },
                ] as const
              ).map((item) => (
                <div
                  key={item.key}
                  className="p-3.5 bg-black border border-neutral-800 rounded-md flex items-start justify-between gap-3"
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-medium text-white">{item.label}</div>
                    <div className="text-[11px] text-neutral-500">{item.desc}</div>
                  </div>
                  {canEditSandboxRules ? (
                    <button
                      type="button"
                      disabled={savingSandboxRules}
                      onClick={() =>
                        void handleUpdateSandboxRule({
                          [item.key]: item.blocked,
                        })
                      }
                      className={`px-2.5 py-1 text-[10px] font-mono uppercase rounded-xs border transition-colors shrink-0 cursor-pointer disabled:opacity-50 ${
                        item.blocked
                          ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30 hover:bg-emerald-500/20'
                          : 'text-amber-300 bg-amber-500/10 border-amber-500/30 hover:bg-amber-500/20'
                      }`}
                    >
                      {item.blocked ? 'Blocked' : 'Allowed'}
                    </button>
                  ) : (
                    <span
                      className={`px-2 py-0.5 text-[10px] font-mono uppercase rounded-xs border shrink-0 ${
                        item.blocked
                          ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                          : 'text-amber-300 bg-amber-500/10 border-amber-500/30'
                      }`}
                    >
                      {item.blocked ? 'Blocked' : 'Allowed'}
                    </span>
                  )}
                </div>
              ))}
            </div>

            {sandboxSummary.recentViolations.length > 0 && (
              <div className="pt-2 border-t border-neutral-800/80 space-y-2">
                <div className="text-[11px] font-medium text-neutral-400">
                  Recent Sandbox Rule Blocks
                </div>
                <div className="space-y-1.5">
                  {sandboxSummary.recentViolations.slice(0, 5).map((v) => (
                    <div
                      key={v.id}
                      className="px-3 py-2 bg-black border border-neutral-800 rounded-md flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-mono text-red-400 shrink-0">
                          {v.method} {v.path}
                        </span>
                        <span className="text-neutral-400 truncate">{v.reason}</span>
                      </div>
                      <span className="font-mono text-neutral-500 shrink-0">{v.actor}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </section>

      </>)}

      {/* SHOP-03: one place to add a shop. The old onboarding form only saved a name and no shop or key. */}
      {isAdminView && (
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg px-5 py-4">
        <div className="flex items-center gap-2">
          <Store size={15} className="text-neutral-300" aria-hidden="true" />
          <h3 className="font-display text-sm font-semibold text-white">Adding a shop</h3>
        </div>
        <p className="mt-1 text-xs text-neutral-400">
          Shops are created in one place: <span className="text-neutral-200">Merchants &amp; Scale → Provision Merchant</span>.
          That one form creates the shop, its scoring policy and its API key, and keeps the read-only access scopes on the shop.
          Use the shop&apos;s ID when you invite or approve a shop user.
        </p>
      </section>
      )}

      {/* Workspace Accounts Directory */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Users size={15} className="text-neutral-300" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-white">
                {isTeam
                  ? `My Team${shops[0]?.name ? `: ${shops[0].name}` : ''}`
                  : canManageUsers
                    ? 'Workspace Operator & Merchant Accounts'
                    : 'Workspace Directory (Read-Only: read_users)'}
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              {isTeam
                ? 'Approve, invite and manage the people of your shop. Store Managers and administrators are managed by the administrator.'
                : canManageUsers
                ? 'Manage Store Manager, Fraud Analyst, Customer Support Agent, and read-only Merchant User roles.'
                : 'Read-only visibility granted via read_users scope. Only Store Managers and Fraud Analysts can modify roles.'}
            </p>
          </div>

          {canManageUsers && Boolean(authToken) && (
            <button
              type="button"
              onClick={() => setShowCreateForm((prev) => !prev)}
              className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 whitespace-nowrap cursor-pointer transition-colors"
            >
              <UserPlus size={13} aria-hidden="true" />
              <span>{showCreateForm ? 'Close Form' : 'Invite Person'}</span>
            </button>
          )}
        </div>

        {shownLink && canManageUsers && (
          <div className="px-5 py-3 border-b border-neutral-800 bg-black/60 text-xs">
            <p className="text-neutral-300 mb-1">One-time link: send it only to that person (shown once, do not share publicly).</p>
            <div className="flex items-center gap-2">
              <input readOnly value={shownLink} onFocus={(e) => e.currentTarget.select()} className="flex-1 h-8 px-2 text-[11px] font-mono bg-black border border-neutral-800 rounded-md text-white" />
              <button type="button" onClick={() => { void copyText(shownLink); }} className="h-8 px-3 text-xs font-semibold text-black bg-white rounded-md cursor-pointer">Copy</button>
              <button type="button" onClick={() => setShownLink(null)} className="h-8 px-3 text-xs text-neutral-300 border border-neutral-800 rounded-md cursor-pointer">Hide</button>
            </div>
          </div>
        )}

        {showCreateForm && canManageUsers && (
          <form
            onSubmit={handleCreateInvitation}
            className="p-5 border-b border-neutral-800 bg-black/60 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">Email</label>
              <input type="email" required maxLength={254} value={inviteEmail} onChange={(e) => setInviteEmail(e.target.value)} placeholder="name@company.com" className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">User ID (unique)</label>
              <input type="text" required minLength={USER_ID_MIN_LEN} maxLength={USER_ID_MAX_LEN} pattern="[A-Za-z0-9._\-]+" value={newUserId} onChange={(e) => setNewUserId(e.target.value)} placeholder="alex.rivera" className="w-full h-9 px-2.5 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">Name (optional)</label>
              <input type="text" maxLength={DISPLAY_NAME_MAX_LEN} value={newDisplayName} onChange={(e) => setNewDisplayName(e.target.value)} placeholder="Alex Rivera" className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">Role</label>
              <select value={newRole} onChange={(e) => setNewRole(e.target.value as UserRole)} className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none cursor-pointer">
                {assignableRoles.map((r) => (
                  <option key={r} value={r}>{ROLE_DEFINITIONS[r].label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">
                Shop (required)
              </label>
              <select
                value={newStoreId}
                required
                disabled={isTeam}
                onChange={(e) => setNewStoreId(e.target.value)}
                className="w-full h-9 px-2 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none cursor-pointer"
              >
                <option value="" disabled>Choose a shop…</option>
                {shops.map((sh) => (
                  <option key={sh.merchantId} value={sh.merchantId}>
                    {sh.name}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" disabled={creating} className="h-9 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer">
              {creating ? 'Sending...' : mailConfigured ? 'Send invitation' : 'Create invitation link'}
            </button>
          </form>
        )}

        {canManageUsers && invitations.some((i) => i.status === 'pending') && (
          <div className="px-5 py-3 border-b border-neutral-800 text-xs">
            <p className="text-neutral-400 mb-1.5">Pending invitations</p>
            <ul className="space-y-1">
              {invitations.filter((i) => i.status === 'pending').map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3">
                  <span className="text-neutral-200 truncate">{i.email} · {ROLE_DEFINITIONS[i.role].label} · expires {new Date(i.expiresAt).toLocaleString()}</span>
                  <button type="button" onClick={() => void handleCancelInvitation(i.id)} className="h-7 px-2.5 text-[11px] text-red-300 border border-red-500/40 rounded-md cursor-pointer">Cancel</button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 px-5 whitespace-nowrap align-middle">User ID</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Name</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Sign-in</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Shop</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Role</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Verification</th>
                <th className="py-2.5 px-4 whitespace-nowrap align-middle">Status</th>
                {canManageUsers && <th className="py-2.5 px-5 whitespace-nowrap align-middle">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {users.map((u) => {
                const isSelf = u.uid === currentUser.uid || u.userId === currentUser.userId;
                const vStatus = u.verificationStatus ?? (u.backendVerified ? 'verified' : 'verified');
                const isPending = vStatus === 'pending_verification';
                const isRejected = vStatus === 'rejected';
                // Google accounts have no password in Tudu, so they cannot get a password reset.
                const hasPassword = u.authSource === 'server_password' && !u.isAdmin;
                const shopName = shops.find((sh) => sh.merchantId === u.storeId)?.name;
                return (
                  <tr key={`${u.uid}_${u.userId}`} className="hover:bg-neutral-900/50 transition-colors">
                    <td className="py-3 px-5 align-middle font-mono text-white whitespace-nowrap">
                      {u.userId}
                      {isSelf && <span className="ml-2 text-[10px] font-mono text-neutral-500 uppercase">(You)</span>}
                    </td>
                    <td className="py-3 px-4 align-middle text-neutral-200 whitespace-nowrap">{u.displayName}</td>
                    <td className="py-3 px-4 align-middle whitespace-nowrap">
                      <span className="font-mono text-[11px] text-neutral-400">{hasPassword ? 'Password' : 'Google'}</span>
                    </td>
                    <td className="py-3 px-4 align-middle whitespace-nowrap">
                      {u.isAdmin ? (
                        <span className="text-[11px] text-neutral-500">All shops</span>
                      ) : canManageUsers && !isTeam ? (
                        <select
                          aria-label={`Shop for ${u.userId}`}
                          value={shopChoice[u.userId] ?? u.storeId ?? ''}
                          onChange={(e) => {
                            const v = e.target.value;
                            setShopChoice((prev) => ({ ...prev, [u.userId]: v }));
                            if (!isPending) void handleUpdateUser(u, u.role, u.status, v);
                          }}
                          className="h-7 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 focus:border-neutral-500 focus:outline-none cursor-pointer w-full max-w-[11rem]"
                        >
                          <option value="" disabled>Choose a shop…</option>
                          {shops.map((sh) => (
                            <option key={sh.merchantId} value={sh.merchantId}>
                              {sh.name}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="text-neutral-300">{shopName ?? '-'}</span>
                      )}
                    </td>
                    <td className="py-3 px-4 align-middle whitespace-nowrap">
                      {canManageUsers && canActOn(u) ? (
                        <select
                          aria-label={`Change role for ${u.userId}`}
                          value={u.role}
                          disabled={isSelf || u.isAdmin}
                          title={isSelf || u.isAdmin ? 'An administrator\'s role cannot be changed here' : undefined}
                          onChange={(e) => void handleUpdateUser(u, e.target.value as UserRole, u.status)}
                          className="disabled:opacity-60 disabled:cursor-default h-7 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 focus:border-neutral-500 focus:outline-none cursor-pointer w-full max-w-[11rem]"
                        >
                          {assignableRoles.map((r) => (
                            <option key={r} value={r}>
                              {ROLE_DEFINITIONS[r].label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <RoleBadge role={u.role} />
                      )}
                      <div className="mt-1 font-mono text-[10px] text-neutral-500">
                        {u.scopes.length} scopes{!isExemptOperationalRole(u.role) ? ' · read-only' : ''}
                      </div>
                    </td>
                    <td className="py-3 px-4 align-middle whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 text-[10px] font-mono rounded-xs border ${
                          isPending
                            ? 'text-amber-300 bg-amber-500/10 border-amber-500/30'
                            : isRejected
                              ? 'text-red-300 bg-red-500/10 border-red-500/30'
                              : 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                        }`}
                      >
                        {isPending ? 'pending' : isRejected ? 'rejected' : 'verified'}
                      </span>
                    </td>
                    <td className="py-3 px-4 align-middle whitespace-nowrap">
                      <span className={`font-mono text-[11px] ${u.status === 'active' ? 'text-emerald-400' : 'text-red-400'}`}>
                        {u.status}
                      </span>
                    </td>
                    {canManageUsers && (
                      <td className="py-3 px-5 align-middle">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-[16rem]">
                          {!canActOn(u) && !isSelf && <span className="text-[11px] text-neutral-600">Managed by the administrator</span>}
                          {canActOn(u) && (<>
                          {isPending && authToken && (
                            <>
                              <button
                                type="button"
                                disabled={verifyingUserId === u.userId}
                                onClick={() => void handleVerifyAccount(u, 'approve')}
                                className="h-7 px-2.5 text-[11px] font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer"
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                disabled={verifyingUserId === u.userId}
                                onClick={() => void handleVerifyAccount(u, 'reject')}
                                className="h-7 px-2.5 text-[11px] font-medium text-red-300 bg-red-950/40 border border-red-500/40 rounded-md hover:bg-red-950/70 disabled:opacity-50 cursor-pointer"
                              >
                                Reject
                              </button>
                            </>
                          )}
                          {!isSelf && !isPending && (
                            <button type="button" onClick={() => void handleSignOutUser(u)} className="h-7 px-2.5 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer whitespace-nowrap">
                              Sign out
                            </button>
                          )}
                          {!isSelf && !isPending && hasPassword && (
                            <button type="button" onClick={() => void handleResetPassword(u)} className="h-7 px-2.5 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer whitespace-nowrap">
                              Reset password
                            </button>
                          )}
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() => void handleUpdateUser(u, u.role, u.status === 'active' ? 'suspended' : 'active')}
                              className="h-7 px-2.5 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer whitespace-nowrap"
                            >
                              {u.status === 'active' ? 'Deactivate' : 'Reactivate'}
                            </button>
                          )}
                          {!isSelf && !isPending && (
                            <button type="button" onClick={() => openEdit(u)} className="h-7 px-2.5 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer whitespace-nowrap">
                              Edit
                            </button>
                          )}
                          {!isSelf && !isTeam && u.status === 'suspended' && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteUser(u)}
                              title="Test accounts only"
                              className="h-7 px-2.5 text-[11px] font-medium text-red-300 bg-red-950/40 border border-red-500/40 rounded-md hover:bg-red-950/70 cursor-pointer"
                            >
                              Delete
                            </button>
                          )}
                          </>)}
                          {isSelf && <span className="text-[11px] text-neutral-600">-</span>}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {editing && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-label={`Edit ${editing.userId}`}>
          <form onSubmit={handleSaveEdit} className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
            <h3 className="font-display text-sm font-semibold text-white">Edit account {editing.userId}</h3>
            <p className="text-xs text-neutral-400">The user ID cannot change. Role, shop and active status are set in the table.</p>
            <label className="block text-xs text-neutral-300">
              Name
              <input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={80} required className="mt-1 w-full h-8 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-100 focus:border-neutral-500 focus:outline-none" />
            </label>
            <label className="block text-xs text-neutral-300">
              Email
              <input type="email" value={editEmail} onChange={(e) => setEditEmail(e.target.value)} className="mt-1 w-full h-8 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-100 focus:border-neutral-500 focus:outline-none" />
            </label>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setEditing(null)} className="h-8 px-3 text-xs text-neutral-300 border border-neutral-800 rounded-md cursor-pointer">Cancel</button>
              <button type="submit" disabled={savingEdit} className="h-8 px-3 text-xs font-semibold text-black bg-white rounded-md disabled:opacity-50 cursor-pointer">{savingEdit ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}

      {/* Role-Based Permission Matrix */}
      {isAdminView && (
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800">
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} className="text-neutral-300" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-white">
              RBAC Permission Matrix
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-neutral-400">
            {canManageUsers
              ? 'Tick or untick a box to change what a role may do. Changes are saved at once, logged, and apply from the next request. Locked rows cannot be changed.'
              : 'What each role may do. Only the Platform Administrator can change this.'}
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 px-5 whitespace-nowrap">Capability</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Module</th>
                {ALL_USER_ROLES.map((r) => (
                  <th
                    key={r}
                    className={`py-2.5 px-4 text-center whitespace-nowrap ${
                      currentUser.role === r ? 'text-white bg-neutral-900/60' : ''
                    }`}
                  >
                    {ROLE_DEFINITIONS[r].shortLabel}
                    {canManageUsers && (
                      <button
                        type="button"
                        onClick={() => void handleResetRolePermissions(r)}
                        disabled={savingPerm}
                        title={`Reset ${ROLE_DEFINITIONS[r].label} to the default permissions`}
                        className="block mx-auto mt-0.5 text-[10px] font-normal text-neutral-500 hover:text-white underline cursor-pointer"
                      >
                        reset
                      </button>
                    )}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/60 text-xs">
              {PERMISSION_CATALOG.map((perm) => (
                <tr key={perm.id} className="hover:bg-neutral-900/40">
                  <td className="py-2.5 px-5 text-neutral-200">
                    {perm.label}
                    {matrixLocked.includes(perm.id) && (
                      <span className="ml-2 inline-flex items-center gap-1 text-[10px] font-mono text-amber-300">
                        <Lock size={10} aria-hidden="true" />
                        locked
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-neutral-500 whitespace-nowrap">
                    {perm.group}
                  </td>
                  {ALL_USER_ROLES.map((r) => {
                    const allowed = hasPermission(r, perm.id);
                    const locked = matrixLocked.includes(perm.id);
                    const readOnlyRole = r === 'auditor' && MUTATION_PERMISSIONS.has(perm.id);
                    if (canManageUsers && !locked && !readOnlyRole) {
                      return (
                        <td
                          key={r}
                          className={`py-2.5 px-4 text-center ${currentUser.role === r ? 'bg-neutral-900/60' : ''}`}
                        >
                          <input
                            type="checkbox"
                            checked={allowed}
                            disabled={savingPerm}
                            onChange={(e) => handleTogglePermission(r, perm.id, e.target.checked)}
                            aria-label={`${ROLE_DEFINITIONS[r].label}: ${perm.label}`}
                            className="w-3.5 h-3.5 accent-pink-500 cursor-pointer"
                          />
                        </td>
                      );
                    }
                    return (
                      <td
                        key={r}
                        className={`py-2.5 px-4 text-center ${
                          currentUser.role === r ? 'bg-neutral-900/60' : ''
                        }`}
                      >
                        {allowed ? (
                          <Check
                            size={14}
                            className="inline-block text-emerald-400"
                            aria-label="Allowed"
                          />
                        ) : (
                          <Minus
                            size={14}
                            className="inline-block text-neutral-700"
                            aria-label="Restricted"
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      )}

      {/* RBAC Audit Trail */}
      {isAdminView && (
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">
              Access &amp; Security History
            </h3>
            <span className="text-xs font-mono text-neutral-500 tabular-nums">
              {auditEvents.length} shown
            </span>
          </div>
          <form
            className="px-5 py-2.5 border-b border-neutral-800 flex items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void searchAudit(false);
            }}
          >
            <input
              type="search"
              value={auditQuery}
              onChange={(e) => setAuditQuery(e.target.value)}
              placeholder="Search by person, action or text (e.g. locked, sign_in, a User ID)"
              aria-label="Search the access and security history"
              maxLength={100}
              className="flex-1 min-w-0 bg-black border border-neutral-800 rounded-md px-2.5 py-1.5 text-xs text-neutral-200 placeholder:text-neutral-600 focus:outline-none focus:border-neutral-600"
            />
            <button
              type="submit"
              disabled={auditBusy}
              className="px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 disabled:opacity-40 cursor-pointer"
            >
              {auditBusy ? 'Searching…' : 'Search'}
            </button>
          </form>
          {auditEvents.length === 0 ? (
            <div className="p-6 text-xs text-neutral-500">
              {auditQuery.trim() ? "No events match this search." : "No access events recorded yet."}
            </div>
          ) : (
            <div className="divide-y divide-neutral-800/70 max-h-96 overflow-y-auto">
              {auditEvents.map((evt) => (
                <div
                  key={evt.eventId}
                  className="px-5 py-3 flex items-start justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <p className="text-neutral-200">{evt.summary}</p>
                    <p className="mt-0.5 font-mono text-[11px] text-neutral-500">
                      actor:{evt.actorUserId} ({evt.actorRole}) · {evt.action}
                    </p>
                  </div>
                  <span className="font-mono text-[11px] text-neutral-500 whitespace-nowrap shrink-0 tabular-nums">
                    {new Date(evt.createdAt).toLocaleString([], {
                      year: 'numeric',
                      month: 'short',
                      day: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false,
                    })}
                  </span>
                </div>
              ))}
              {auditNextBefore !== null && (
                <div className="px-5 py-3 text-center">
                  <button
                    type="button"
                    disabled={auditBusy}
                    onClick={() => void searchAudit(true)}
                    className="px-3 py-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 disabled:opacity-40 cursor-pointer"
                  >
                    {auditBusy ? 'Loading…' : 'Show older events'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

      </div>
      )}
    </div>
  );
}
