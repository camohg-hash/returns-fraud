import { useCallback, useEffect, useState } from 'react';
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
  DISPLAY_NAME_MAX_LEN,
  MERCHANT_NAME_MAX_LEN,
  ONBOARDING_READ_ONLY_SCOPES,
  PASSWORD_MIN_LEN,
  PERMISSION_CATALOG,
  ROLE_DEFINITIONS,
  SCOPE_METADATA,
  STORE_DOMAIN_MAX_LEN,
  STORE_ID_MAX_LEN,
  USER_ID_MAX_LEN,
  hasPermission,
  isExemptOperationalRole,
  validateRegistrationFields,
} from '../engine/rbac';
import type {
  AccountStatus,
  AuthenticatedUser,
  MerchantOnboardingRecord,
  OnboardingReadOnlyScope,
  RbacAuditRecord,
  UserRole,
} from '../engine/rbac';
import {
  FIREBASE_PROJECT_ID,
  createFirestoreMerchantOnboarding,
  listFirestoreMerchantOnboardings,
  listFirestoreRbacAudit,
  listFirestoreUsers,
  updateFirestoreUserRole,
} from '../firebase';

import { QrCodeDisplay } from './QrCodeDisplay';
import { appendInteractionEvent } from '../hooks/useInteractionAnalytics';

interface AccessControlViewProps {
  currentUser: AuthenticatedUser;
  authToken: string | null;
  onUserUpdated: (updated: AuthenticatedUser) => void;
  onSessionUpgraded?: (updated: AuthenticatedUser, upgradedToken: string) => void;
  onSignOut: () => void;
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
}: AccessControlViewProps) {
  const canManageUsers =
    hasPermission(currentUser.role, 'rbac:manage_users') || Boolean(currentUser.isAdmin);
  const isFirebaseSession = currentUser.authSource !== 'server_password';

  const [users, setUsers] = useState<AuthenticatedUser[]>([currentUser]);
  const [onboardings, setOnboardings] = useState<MerchantOnboardingRecord[]>([]);
  const [auditEvents, setAuditEvents] = useState<RbacAuditRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Inline create team member form (for Store Managers & Fraud Analysts)
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newUserId, setNewUserId] = useState('');
  const [newDisplayName, setNewDisplayName] = useState('');
  const [newRole, setNewRole] = useState<UserRole>('merchant_user');
  const [newStoreId, setNewStoreId] = useState(currentUser.storeId || '');
  const [newPassword, setNewPassword] = useState('');
  const [creating, setCreating] = useState(false);

  // Merchant Onboarding form (enforces only_request, read_orders, read_customers, read_returns, read_users)
  const [merchantName, setMerchantName] = useState('');
  const [storeDomain, setStoreDomain] = useState('');
  const [platform, setPlatform] = useState<MerchantOnboardingRecord['platform']>('shopify');
  const [selectedScopes, setSelectedScopes] = useState<OnboardingReadOnlyScope[]>([
    ...ONBOARDING_READ_ONLY_SCOPES,
  ]);
  const [onboardingBusy, setOnboardingBusy] = useState(false);

  // Backend admin verification key state
  const [verificationMeta, setVerificationMeta] = useState<{
    configuredViaEnv: boolean;
    claimedFallbackActive: boolean;
    verificationKeyReady: boolean;
    claimedAt: string | null;
  } | null>(null);
  const [claimKeyInput, setClaimKeyInput] = useState('');
  const [claimingKey, setClaimingKey] = useState(false);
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

  const loadDirectory = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const mergedUsers = new Map<string, AuthenticatedUser>();
      const mergedMerchants = new Map<string, MerchantOnboardingRecord>();
      const mergedAudits = new Map<string, RbacAuditRecord>();

      if (isFirebaseSession) {
        const [fbUsers, fbMerchants, fbAudit] = await Promise.all([
          listFirestoreUsers(currentUser).catch(() => []),
          listFirestoreMerchantOnboardings(currentUser).catch(() => []),
          listFirestoreRbacAudit(currentUser).catch(() => []),
        ]);
        for (const u of fbUsers) mergedUsers.set(u.userId, u);
        for (const m of fbMerchants) mergedMerchants.set(m.onboardingId, m);
        for (const a of fbAudit) mergedAudits.set(a.eventId, a);
      }

      if (authToken) {
        const headers: Record<string, string> = {
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        };
        const [usersRes, onboardRes, auditRes, verifyStatusRes] = await Promise.all([
          fetch('/api/auth/users', { headers }),
          fetch('/api/onboarding/merchants', { headers }),
          fetch('/api/auth/audit', { headers }),
          fetch('/api/auth/verification-status', { headers }),
        ]);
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
          const data = (await auditRes.json()) as { events?: RbacAuditRecord[] };
          if (Array.isArray(data.events)) {
            for (const a of data.events) mergedAudits.set(a.eventId, a);
          }
        }
        if (verifyStatusRes.ok) {
          const data = (await verifyStatusRes.json()) as {
            ok?: boolean;
            verification?: {
              configuredViaEnv: boolean;
              claimedFallbackActive: boolean;
              verificationKeyReady: boolean;
              claimedAt: string | null;
            };
            sandbox_rules?: SandboxRulesSummary;
          };
          if (data.ok && data.verification) {
            setVerificationMeta(data.verification);
          }
          if (data.ok && data.sandbox_rules) {
            setSandboxSummary(data.sandbox_rules);
          }
        }
      }

      // Always ensure sandbox rules posture is loaded even without an admin session
      const sandboxRes = await fetch('/api/v1/sandbox-rules').catch(() => null);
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
  }, [authToken, currentUser, isFirebaseSession]);

  useEffect(() => {
    void loadDirectory();
  }, [loadDirectory]);

  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 5000);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  const handleUpdateUser = async (
    target: AuthenticatedUser,
    nextRole: UserRole,
    nextStatus: AccountStatus
  ) => {
    if (!canManageUsers) return;
    setError(null);
    try {
      if (isFirebaseSession && target.authSource !== 'server_password') {
        await updateFirestoreUserRole({
          targetUid: target.uid,
          role: nextRole,
          status: nextStatus,
        });
        const updated: AuthenticatedUser = {
          ...target,
          role: nextRole,
          scopes: [...ROLE_DEFINITIONS[nextRole].scopes],
          status: nextStatus,
          updatedAt: new Date().toISOString(),
        };
        setUsers((prev) => prev.map((u) => (u.uid === target.uid ? updated : u)));
        if (target.uid === currentUser.uid) {
          onUserUpdated(updated);
        }
        setFeedback(`Updated ${target.userId} to ${ROLE_DEFINITIONS[nextRole].label}.`);
      } else if (authToken) {
        const res = await fetch(
          `/api/auth/users/${encodeURIComponent(target.userId)}/role`,
          {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`,
              'X-Requested-With': 'ReturnsFraudConsole',
            },
            body: JSON.stringify({ role: nextRole, status: nextStatus }),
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
        setFeedback(`Updated ${target.userId} to ${ROLE_DEFINITIONS[nextRole].label}.`);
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
          body: JSON.stringify({ decision }),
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

  const handleClaimVerificationKey = async (e: FormEvent) => {
    e.preventDefault();
    if (!canManageUsers || !authToken || claimingKey) return;
    setError(null);
    setClaimingKey(true);
    try {
      const res = await fetch('/api/auth/verification-key/claim', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({ verificationKey: claimKeyInput }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        verification?: {
          configuredViaEnv: boolean;
          claimedFallbackActive: boolean;
          verificationKeyReady: boolean;
          claimedAt: string | null;
        };
        error?: string;
      };
      if (!res.ok || !data.ok || !data.verification) {
        setError(data.error ?? 'Unable to save admin verification key.');
        return;
      }
      setVerificationMeta(data.verification);
      setClaimKeyInput('');
      setFeedback(
        'Merchant Admin verification key initialized on the backend. You can now use it for immediate onboarding verification.'
      );
      void loadDirectory();
    } catch {
      setError('Network error saving admin verification key.');
    } finally {
      setClaimingKey(false);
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
    try {
      await navigator.clipboard.writeText(text);
      setCopiedPhoneField(field);
      window.setTimeout(() => setCopiedPhoneField(null), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleCreateTeamAccount = async (e: FormEvent) => {
    e.preventDefault();
    if (creating) return;
    setError(null);

    if (!authToken) {
      setError('Backend-verified session token is required to create accounts.');
      return;
    }

    const requestedScopes = isExemptOperationalRole(newRole)
      ? undefined
      : [...ONBOARDING_READ_ONLY_SCOPES];

    const check = validateRegistrationFields({
      userId: newUserId,
      displayName: newDisplayName,
      role: newRole,
      storeId: newStoreId,
      password: newPassword,
      requestedScopes,
    });
    if (!check.ok) {
      setError(check.error);
      return;
    }

    setCreating(true);
    try {
      const challengeRes = await fetch('/api/auth/challenge', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({ action: 'register', userId: check.normalizedUserId }),
      });
      const challengeData = (await challengeRes.json().catch(() => ({}))) as {
        ok?: boolean;
        challenge_token?: string;
        error?: string;
      };
      if (!challengeRes.ok || !challengeData.ok || !challengeData.challenge_token) {
        setError(challengeData.error ?? 'Failed to obtain backend verification challenge.');
        return;
      }

      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${authToken}`,
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({
          userId: check.normalizedUserId,
          displayName: check.cleanDisplayName,
          role: check.role,
          storeId: check.cleanStoreId,
          password: newPassword,
          requestedScopes,
          verificationChallenge: challengeData.challenge_token,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        user?: AuthenticatedUser;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.user) {
        setError(data.error ?? 'Unable to create team account.');
        return;
      }
      setNewUserId('');
      setNewDisplayName('');
      setNewPassword('');
      setShowCreateForm(false);
      setFeedback(
        `Created and backend-verified ${ROLE_DEFINITIONS[data.user.role].label} account "${data.user.userId}".`
      );
      void loadDirectory();
    } catch {
      setError('Network error creating team account.');
    } finally {
      setCreating(false);
    }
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

      if (isFirebaseSession) {
        await createFirestoreMerchantOnboarding({
          actor: currentUser,
          merchantName,
          storeDomain,
          platform,
          requestedScopes: selectedScopes,
        }).catch(() => {});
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
    <div className="space-y-6">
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
                {currentUser.authSource === 'firebase_google'
                  ? 'Firebase Google SSO'
                  : currentUser.authSource === 'firebase_password'
                    ? 'Firebase Password'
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

      {/* Backend Verification Key Control (Admins Only) */}
      {canManageUsers && verificationMeta && (
        <section className="bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <KeyRound size={15} className="text-neutral-300" aria-hidden="true" />
                <h3 className="font-display text-sm font-semibold text-white">
                  Merchant Admin Backend Verification
                </h3>
              </div>
              <p className="mt-0.5 text-xs text-neutral-400">
                Every account creation and sign-in requires a single-use backend challenge and
                server-side verification. Self-registered accounts remain pending until approved
                below or verified with the Admin Verification Code.
              </p>
            </div>
            <span
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono rounded-md border whitespace-nowrap ${
                verificationMeta.verificationKeyReady
                  ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                  : 'text-amber-300 bg-amber-500/10 border-amber-500/30'
              }`}
            >
              <ShieldCheck size={12} aria-hidden="true" />
              <span>
                {verificationMeta.configuredViaEnv
                  ? 'Env Secret Active'
                  : verificationMeta.claimedFallbackActive
                    ? 'Admin Key Active'
                    : 'Manual Admin Approval Only'}
              </span>
            </span>
          </div>

          {!verificationMeta.verificationKeyReady && (
            <form
              onSubmit={handleClaimVerificationKey}
              className="pt-2 border-t border-neutral-800/80 flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[220px]">
                <label
                  htmlFor="claim-admin-verification-key"
                  className="block text-[11px] font-medium text-neutral-400 mb-1"
                >
                  First-Run Admin Verification Code (8+ chars, hashed on server)
                </label>
                <input
                  id="claim-admin-verification-key"
                  type="password"
                  required
                  minLength={PASSWORD_MIN_LEN}
                  value={claimKeyInput}
                  onChange={(e) => setClaimKeyInput(e.target.value)}
                  placeholder="Set one-time onboarding verification code"
                  className="w-full h-9 px-3 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
                />
              </div>
              <button
                type="submit"
                disabled={claimingKey}
                className="h-9 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
              >
                {claimingKey ? 'Saving...' : 'Initialize Verification Code'}
              </button>
            </form>
          )}
        </section>
      )}

      {/* Merchant Onboarding — Strict Read-Only Scopes Enforcer */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Store size={15} className="text-neutral-300" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-white">
                Merchant Onboarding (Read-Only Scope Policy)
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              All merchant onboarding connections are strictly locked to{' '}
              <span className="font-mono text-neutral-200">
                only_request, read_orders, read_customers, read_returns, read_users
              </span>
              . Write scopes are automatically rejected at both the API and Firestore rules layers.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-mono text-amber-300 bg-amber-500/10 border border-amber-500/30 rounded-md whitespace-nowrap">
            <Lock size={11} aria-hidden="true" />
            <span>5 Read-Only Scopes Enforced</span>
          </span>
        </div>

        <form onSubmit={handleOnboardMerchant} className="p-5 border-b border-neutral-800 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label
                htmlFor="onboard-merchant-name"
                className="block text-[11px] font-medium text-neutral-400 mb-1"
              >
                Merchant Name
              </label>
              <input
                id="onboard-merchant-name"
                type="text"
                required
                maxLength={MERCHANT_NAME_MAX_LEN}
                value={merchantName}
                onChange={(e) => setMerchantName(e.target.value)}
                placeholder="Northstar Apparel"
                className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="onboard-store-domain"
                className="block text-[11px] font-medium text-neutral-400 mb-1"
              >
                Store Domain / ID
              </label>
              <input
                id="onboard-store-domain"
                type="text"
                required
                maxLength={STORE_DOMAIN_MAX_LEN}
                value={storeDomain}
                onChange={(e) => setStoreDomain(e.target.value)}
                placeholder="northstar.myshopify.com"
                className="w-full h-9 px-2.5 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="onboard-platform"
                className="block text-[11px] font-medium text-neutral-400 mb-1"
              >
                Platform
              </label>
              <select
                id="onboard-platform"
                value={platform}
                onChange={(e) =>
                  setPlatform(e.target.value as MerchantOnboardingRecord['platform'])
                }
                className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none cursor-pointer"
              >
                <option value="shopify">Shopify OMS</option>
                <option value="loop">Loop Returns</option>
                <option value="narvar">Narvar</option>
                <option value="pos_store">Retail POS</option>
                <option value="custom">Custom Connector</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={onboardingBusy}
              className="h-9 px-4 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer transition-colors"
            >
              {onboardingBusy ? 'Onboarding...' : 'Onboard Merchant'}
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
            <div className="p-3 bg-black border border-neutral-800 rounded-md space-y-2">
              <div className="text-[11px] font-medium text-emerald-400">
                Permitted Onboarding Scopes (Select Subset or All)
              </div>
              <div className="space-y-1.5">
                {ONBOARDING_READ_ONLY_SCOPES.map((scope) => {
                  const checked = selectedScopes.includes(scope);
                  return (
                    <label
                      key={scope}
                      className="flex items-start gap-2 text-xs text-neutral-300 cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOnboardingScope(scope)}
                        className="mt-0.5 h-3.5 w-3.5 rounded-xs accent-white cursor-pointer"
                      />
                      <span>
                        <span className="font-mono text-white">{scope}</span>
                        <span className="text-neutral-500"> — {SCOPE_METADATA[scope].description}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </div>

            <div className="p-3 bg-black border border-neutral-800 rounded-md space-y-2">
              <div className="text-[11px] font-medium text-red-400">
                Blocked Write Scopes (Denied During Onboarding)
              </div>
              <div className="space-y-1.5">
                {BLOCKED_WRITE_SCOPES.map((scope) => (
                  <div
                    key={scope}
                    className="flex items-center justify-between text-xs text-neutral-500"
                  >
                    <span className="font-mono line-through">{scope}</span>
                    <span className="text-[10px] font-mono uppercase text-red-400">Blocked</span>
                  </div>
                ))}
              </div>
              <p className="pt-1 text-[11px] text-neutral-500 leading-relaxed">
                Write permissions are reserved exclusively for exempt operational roles (Store
                Managers and Fraud Analysts).
              </p>
            </div>
          </div>
        </form>

        {onboardings.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                  <th className="py-2.5 px-5 whitespace-nowrap">Merchant</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Domain</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Platform</th>
                  <th className="py-2.5 px-4 whitespace-nowrap">Enforced Scopes</th>
                  <th className="py-2.5 px-5 text-right whitespace-nowrap">Onboarded By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-neutral-800/70 text-xs">
                {onboardings.map((m) => (
                  <tr key={m.onboardingId} className="hover:bg-neutral-900/40">
                    <td className="py-2.5 px-5 font-medium text-white whitespace-nowrap">
                      {m.merchantName}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-neutral-300 whitespace-nowrap">
                      {m.storeDomain}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-neutral-400 uppercase whitespace-nowrap">
                      {m.platform}
                    </td>
                    <td className="py-2.5 px-4">
                      <div className="flex flex-wrap gap-1">
                        {m.scopes.map((s) => (
                          <span
                            key={s}
                            className="px-1.5 py-0.5 text-[10px] font-mono bg-black border border-neutral-800 text-neutral-300 rounded-xs"
                          >
                            {s}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-2.5 px-5 text-right font-mono text-neutral-400 whitespace-nowrap">
                      {m.createdByUserId}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Workspace Accounts Directory */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Users size={15} className="text-neutral-300" aria-hidden="true" />
              <h3 className="font-display text-sm font-semibold text-white">
                {canManageUsers
                  ? 'Workspace Operator & Merchant Accounts'
                  : 'Workspace Directory (Read-Only: read_users)'}
              </h3>
            </div>
            <p className="mt-0.5 text-xs text-neutral-400">
              {canManageUsers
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
              <span>{showCreateForm ? 'Close Form' : 'Add Account'}</span>
            </button>
          )}
        </div>

        {showCreateForm && canManageUsers && (
          <form
            onSubmit={handleCreateTeamAccount}
            className="p-5 border-b border-neutral-800 bg-black/60 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end"
          >
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">
                User ID
              </label>
              <input
                type="text"
                required
                maxLength={USER_ID_MAX_LEN}
                value={newUserId}
                onChange={(e) => setNewUserId(e.target.value)}
                placeholder="merchant-acme"
                className="w-full h-9 px-2.5 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">
                Full Name
              </label>
              <input
                type="text"
                required
                maxLength={DISPLAY_NAME_MAX_LEN}
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                placeholder="Alex Rivera"
                className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">
                Role
              </label>
              <select
                value={newRole}
                onChange={(e) => setNewRole(e.target.value as UserRole)}
                className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none cursor-pointer"
              >
                {ALL_USER_ROLES.map((r) => (
                  <option key={r} value={r}>
                    {ROLE_DEFINITIONS[r].label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-medium text-neutral-400 mb-1">
                Initial Password (8+ chars)
              </label>
              <input
                type="password"
                required
                minLength={PASSWORD_MIN_LEN}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Set password"
                className="w-full h-9 px-2.5 text-xs bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                maxLength={STORE_ID_MAX_LEN}
                value={newStoreId}
                onChange={(e) => setNewStoreId(e.target.value)}
                placeholder="Store ID"
                aria-label="Optional Store ID"
                className="w-24 h-9 px-2 text-xs font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none"
              />
              <button
                type="submit"
                disabled={creating}
                className="flex-1 h-9 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 whitespace-nowrap cursor-pointer"
              >
                {creating ? 'Creating...' : 'Create'}
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-neutral-800 text-xs font-medium text-neutral-400">
                <th className="py-2.5 px-5 whitespace-nowrap">User ID</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Operator</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Assigned Role</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Enforced Scopes</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Verification</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                {canManageUsers && (
                  <th className="py-2.5 px-5 text-right whitespace-nowrap">Role &amp; Verification</th>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/70 text-xs">
              {users.map((u) => {
                const isSelf = u.uid === currentUser.uid || u.userId === currentUser.userId;
                const vStatus = u.verificationStatus ?? (u.backendVerified ? 'verified' : 'verified');
                const isPending = vStatus === 'pending_verification';
                const isRejected = vStatus === 'rejected';
                return (
                  <tr key={`${u.uid}_${u.userId}`} className="hover:bg-neutral-900/50 transition-colors">
                    <td className="py-3 px-5 font-mono text-white whitespace-nowrap">
                      {u.userId}
                      {isSelf && (
                        <span className="ml-2 text-[10px] font-mono text-neutral-500 uppercase">
                          (You)
                        </span>
                      )}
                    </td>
                    <td className="py-3 px-4 text-neutral-200 whitespace-nowrap">
                      {u.displayName}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <RoleBadge role={u.role} />
                    </td>
                    <td className="py-3 px-4">
                      <span className="font-mono text-[11px] text-neutral-400">
                        {u.scopes.length} scopes
                        {!isExemptOperationalRole(u.role) ? ' (read-only)' : ''}
                      </span>
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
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
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span
                        className={`font-mono text-[11px] ${
                          u.status === 'active' ? 'text-emerald-400' : 'text-red-400'
                        }`}
                      >
                        {u.status}
                      </span>
                    </td>
                    {canManageUsers && (
                      <td className="py-3 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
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
                          <select
                            aria-label={`Change role for ${u.userId}`}
                            value={u.role}
                            onChange={(e) =>
                              void handleUpdateUser(
                                u,
                                e.target.value as UserRole,
                                u.status
                              )
                            }
                            className="h-7 px-2 text-xs bg-black border border-neutral-800 rounded-md text-neutral-200 focus:border-neutral-500 focus:outline-none cursor-pointer"
                          >
                            {ALL_USER_ROLES.map((r) => (
                              <option key={r} value={r}>
                                {ROLE_DEFINITIONS[r].label}
                              </option>
                            ))}
                          </select>
                          {!isSelf && (
                            <button
                              type="button"
                              onClick={() =>
                                void handleUpdateUser(
                                  u,
                                  u.role,
                                  u.status === 'active' ? 'suspended' : 'active'
                                )
                              }
                              className="h-7 px-2.5 text-[11px] font-medium text-neutral-300 bg-neutral-900 border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer"
                            >
                              {u.status === 'active' ? 'Suspend' : 'Activate'}
                            </button>
                          )}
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

      {/* Role-Based Permission Matrix */}
      <section className="bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-neutral-800">
          <div className="flex items-center gap-2">
            <ShieldCheck size={15} className="text-neutral-300" aria-hidden="true" />
            <h3 className="font-display text-sm font-semibold text-white">
              RBAC Permission Matrix
            </h3>
          </div>
          <p className="mt-0.5 text-xs text-neutral-400">
            Non-exempt merchant/onboarding accounts are restricted to read-only scopes; Store
            Managers, Fraud Analysts, and Customer Support Agents are exempt.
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
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-neutral-800/60 text-xs">
              {PERMISSION_CATALOG.map((perm) => (
                <tr key={perm.id} className="hover:bg-neutral-900/40">
                  <td className="py-2.5 px-5 text-neutral-200">{perm.label}</td>
                  <td className="py-2.5 px-4 font-mono text-neutral-500 whitespace-nowrap">
                    {perm.group}
                  </td>
                  {ALL_USER_ROLES.map((r) => {
                    const allowed = hasPermission(r, perm.id);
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

      {/* RBAC Audit Trail + Firebase Email/Password Setup Note */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <section className="lg:col-span-7 bg-neutral-950 border border-neutral-800 rounded-lg overflow-hidden">
          <div className="px-5 py-3.5 border-b border-neutral-800 flex items-center justify-between">
            <h3 className="font-display text-sm font-semibold text-white">
              Recent Access &amp; Onboarding Events
            </h3>
            <span className="text-xs font-mono text-neutral-500 tabular-nums">
              {auditEvents.length} events
            </span>
          </div>
          {auditEvents.length === 0 ? (
            <div className="p-6 text-xs text-neutral-500">
              No access events recorded in this session yet.
            </div>
          ) : (
            <div className="divide-y divide-neutral-800/70 max-h-64 overflow-y-auto">
              {auditEvents.slice(0, 15).map((evt) => (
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
                    {new Date(evt.createdAt).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                      hour12: false,
                    })}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="lg:col-span-5 bg-neutral-950 border border-neutral-800 rounded-lg p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-medium text-white">
            <KeyRound size={14} className="text-neutral-300" aria-hidden="true" />
            <span>Firebase Console Provider Setup</span>
          </div>
          <p className="text-xs text-neutral-400 leading-relaxed">
            Google Sign-In and Firestore RBAC rules (including read-only merchant onboarding scope
            enforcement) are live for project{' '}
            <span className="font-mono text-neutral-200">{FIREBASE_PROJECT_ID}</span>. To also
            enable native Firebase Email/Password auth:
          </p>
          <ol className="text-xs text-neutral-300 space-y-1.5 list-decimal list-inside">
            <li>Open the Firebase Console for project {FIREBASE_PROJECT_ID}.</li>
            <li>Go to Build &rarr; Authentication &rarr; Sign-in method.</li>
            <li>Enable the Email/Password provider and click Save.</li>
          </ol>
        </section>
      </div>
    </div>
  );
}
