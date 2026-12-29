import { useCallback, useEffect, useRef, useState } from 'react';
import { useFormErrors } from '../formErrors';
import { copyText } from '../copyText';
import type { FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Mail,
  QrCode,
  RefreshCw,
  Smartphone,
} from 'lucide-react';
import {
  DISPLAY_NAME_MAX_LEN,
  ONBOARDING_READ_ONLY_SCOPES,
  PASSWORD_MIN_LEN,
  USER_ID_HELP,
  USER_ID_MAX_LEN,
  EMAIL_MAX_LEN,
  validateRegistrationFields,
} from '../engine/rbac';
import type { AuthenticatedUser } from '../engine/rbac';
import {
  VerificationRequiredError,
  renderGoogleSignInButton,
  verifyGoogleSessionWithBackend,
} from '../googleSignIn';
import { QrCodeDisplay } from './QrCodeDisplay';
import { TuduLogo } from './TuduLogo';
import { useToast } from '../toast';

// The administrator's address is set once, as ADMIN_EMAIL on the server. The screen asks the server for it.
export let MERCHANT_VERIFICATION_EMAIL = '';
export const adminEmailReady: Promise<void> =
  typeof fetch === 'function' && typeof window !== 'undefined'
    ? fetch('/api/auth/public-config', { headers: { 'X-Requested-With': 'ReturnsFraudConsole' } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: { adminEmail?: unknown; adminEmails?: unknown } | null) => {
          // Every administrator gets the message (addresses separated by commas in the mailto link).
          const all = Array.isArray(d?.adminEmails)
            ? d.adminEmails.filter((e): e is string => typeof e === 'string' && /^[^\s@,?&]+@[^\s@,?&]+$/.test(e.trim())).map((e) => e.trim())
            : [];
          if (all.length > 0) MERCHANT_VERIFICATION_EMAIL = all.join(',');
          else if (d && typeof d.adminEmail === 'string') MERCHANT_VERIFICATION_EMAIL = d.adminEmail.trim();
        })
        .catch(() => undefined)
    : Promise.resolve();

export interface PendingQrAuthRequest {
  sessionId: string;
  confirmCode: string;
}

export interface EmailVerificationRedirectState {
  accountIdentifier: string;
  displayName?: string;
  method: 'signin' | 'signup' | 'google';
  message: string;
}

function sanitizeMailtoField(value: string | undefined, maxLen = 80): string {
  return (value ?? '')
    .replace(/[\r\n\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, maxLen);
}

export function buildVerificationMailtoHref(params: {
  accountIdentifier?: string;
  displayName?: string;
  method?: 'signin' | 'signup' | 'google';
}): string {
  const safeId = sanitizeMailtoField(params.accountIdentifier, 80);
  const safeName = sanitizeMailtoField(params.displayName, 60);
  const methodLabel =
    params.method === 'google'
      ? 'Google Sign-In'
      : params.method === 'signup'
        ? 'Account Creation'
        : 'Merchant / User Login';

  const subject = safeId
    ? `Tudu Account Verification Request — ${safeId}`
    : 'Tudu Merchant / User Account Verification Request';

  const bodyLines = [
    'Hello,',
    '',
    'I am requesting verification for my Tudu merchant/user account:',
    safeId ? `Account / Email: ${safeId}` : 'Account / Email: [Enter your User ID or email]',
    ...(safeName ? [`Name: ${safeName}`] : []),
    `Login Method: ${methodLabel}`,
    '',
    'Please verify my account access. Thank you.',
  ];

  return `mailto:${MERCHANT_VERIFICATION_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines.join('\n'))}`;
}

function triggerVerificationEmailRedirect(mailtoHref: string): void {
  if (typeof document === 'undefined') return;
  if (!mailtoHref.startsWith(`mailto:${MERCHANT_VERIFICATION_EMAIL}?`)) return;
  try {
    const link = document.createElement('a');
    link.href = mailtoHref;
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } catch {
    // Fallback link button remains visible on screen
  }
}

interface AuthGateViewProps {
  onAuthenticated: (
    user: AuthenticatedUser,
    token: string | null,
    options?: { viaQr?: boolean }
  ) => void;
  pendingQrRequest?: PendingQrAuthRequest | null;
  /** Clicking the logo opens the public home page. */
  onShowHome?: () => void;
  initialVerificationRedirect?: EmailVerificationRedirectState | null;
}

type AuthMode = 'signin' | 'qr' | 'signup' | 'forgot' | 'reset' | 'invite';

interface ActiveQrSession {
  sessionId: string;
  pollSecret: string;
  confirmCode: string;
  expiresAtMs: number;
  scanUrl: string;
}

async function requestBackendChallenge(
  action: 'register' | 'login',
  userId: string
): Promise<{ ok: true; challengeToken: string } | { ok: false; error: string }> {
  const res = await fetch('/api/auth/challenge', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'ReturnsFraudConsole',
    },
    body: JSON.stringify({ action, userId }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    challenge_token?: string;
    error?: string;
  };
  if (!res.ok || !data.ok || !data.challenge_token) {
    return { ok: false, error: data.error ?? 'Backend verification check failed.' };
  }
  return { ok: true, challengeToken: data.challenge_token };
}

function formatCountdown(remainingSeconds: number): string {
  const clamped = Math.max(0, remainingSeconds);
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function AuthGateView({
  onAuthenticated,
  pendingQrRequest,
  initialVerificationRedirect = null,
  onShowHome,
}: AuthGateViewProps) {
  const [, setAdminEmailLoaded] = useState(MERCHANT_VERIFICATION_EMAIL);
  useEffect(() => {
    void adminEmailReady.then(() => setAdminEmailLoaded(MERCHANT_VERIFICATION_EMAIL));
  }, []);
  const [mode, setMode] = useState<AuthMode>('signin');
  const [userId, setUserId] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [email, setEmail] = useState('');
  const [shopId, setShopId] = useState('');
  const [linkToken, setLinkToken] = useState('');
  const [inviteInfo, setInviteInfo] = useState<{ email: string; role: string; userId: string } | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const formRoot = useRef<HTMLElement | null>(null);
  useFormErrors(formRoot, error);
  const [notice, setNotice] = useState<string | null>(null);
  useToast(notice, 'success');
  const [submitting, setSubmitting] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [verificationRedirect, setVerificationRedirect] =
    useState<EmailVerificationRedirectState | null>(initialVerificationRedirect);

  const redirectToVerificationEmail = useCallback(
    (next: EmailVerificationRedirectState) => {
      setVerificationRedirect(next);
      setError(null);
      setNotice(null);
      const href = buildVerificationMailtoHref({
        accountIdentifier: next.accountIdentifier,
        displayName: next.displayName,
        method: next.method,
      });
      triggerVerificationEmailRedirect(href);
    },
    []
  );

  useEffect(() => {
    if (initialVerificationRedirect) {
      setVerificationRedirect(initialVerificationRedirect);
    }
  }, [initialVerificationRedirect]);

  // One-time links from email: ?reset=<token> or ?invite=<token>. Read once, then removed from the address bar.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const resetToken = params.get('reset');
    const inviteToken = params.get('invite');
    if (!resetToken && !inviteToken) return;
    params.delete('reset');
    params.delete('invite');
    const qs = params.toString();
    window.history.replaceState(null, '', window.location.pathname + (qs ? `?${qs}` : '') + window.location.hash);
    const post = (url: string, token: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ReturnsFraudConsole' },
        body: JSON.stringify({ token }),
      }).then((r) => r.json().catch(() => ({}))) as Promise<{
        ok?: boolean;
        email?: string;
        userId?: string;
        role?: string;
        displayName?: string;
      }>;
    if (resetToken) {
      void post('/api/auth/password/reset/check', resetToken).then((d) => {
        if (d.ok) {
          setLinkToken(resetToken);
          setMode('reset');
        } else {
          setError('This reset link is not valid or has expired. Request a new one.');
        }
      });
    } else if (inviteToken) {
      void post('/api/auth/invitations/preview', inviteToken).then((d) => {
        if (d.ok) {
          setLinkToken(inviteToken);
          setInviteInfo({ email: d.email ?? '', role: d.role ?? '', userId: d.userId ?? '' });
          if (d.userId) setUserId(d.userId);
          if (d.displayName) setDisplayName(d.displayName);
          setMode('invite');
        } else {
          setError('This invitation is not valid or has expired. Ask the administrator for a new one.');
        }
      });
    }
  }, []);

  // QR Code Authentication State
  const [qrSession, setQrSession] = useState<ActiveQrSession | null>(null);
  const [qrStatus, setQrStatus] = useState<
    'idle' | 'loading' | 'pending' | 'expired' | 'rejected' | 'error'
  >('idle');
  const [qrSecondsLeft, setQrSecondsLeft] = useState(0);
  const [copiedQrLink, setCopiedQrLink] = useState(false);
  useToast(copiedQrLink ? 'Copied to clipboard' : null, 'success');
  const qrRequestSeqRef = useRef(0);
  const qrInFlightRef = useRef(false);

  const createFreshQrSession = useCallback(async () => {
    if (qrInFlightRef.current) return;
    qrInFlightRef.current = true;
    const reqSeq = qrRequestSeqRef.current + 1;
    qrRequestSeqRef.current = reqSeq;

    setQrStatus('loading');
    setError(null);
    setNotice(null);
    setCopiedQrLink(false);

    try {
      const res = await fetch('/api/auth/qr/session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({}),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        session_id?: string;
        poll_secret?: string;
        confirm_code?: string;
        expires_at?: string;
        ttl_seconds?: number;
        error?: string;
      };
      if (qrRequestSeqRef.current !== reqSeq) return;

      if (
        !res.ok ||
        !data.ok ||
        !data.session_id ||
        !data.poll_secret ||
        !data.confirm_code ||
        !data.expires_at
      ) {
        setError(data.error ?? 'Unable to generate QR sign-in code.');
        setQrSession(null);
        setQrStatus('error');
        return;
      }

      const origin =
        typeof window !== 'undefined' && window.location.origin
          ? window.location.origin
          : '';
      const scanUrl = `${origin}/?qr_auth=${encodeURIComponent(data.session_id)}&qr_code=${encodeURIComponent(data.confirm_code)}`;
      const expiresAtMs = new Date(data.expires_at).getTime();

      setQrSession({
        sessionId: data.session_id,
        pollSecret: data.poll_secret,
        confirmCode: data.confirm_code,
        expiresAtMs,
        scanUrl,
      });
      setQrSecondsLeft(Math.max(0, Math.ceil((expiresAtMs - Date.now()) / 1000)));
      setQrStatus('pending');
    } catch {
      if (qrRequestSeqRef.current !== reqSeq) return;
      setError('Unable to reach authentication server.');
      setQrSession(null);
      setQrStatus('error');
    } finally {
      if (qrRequestSeqRef.current === reqSeq) {
        qrInFlightRef.current = false;
      }
    }
  }, []);

  // Request a fresh QR session when entering the QR Code tab if idle or expired/expiring
  useEffect(() => {
    if (mode !== 'qr') return;
    const isStale =
      !qrSession || Date.now() >= qrSession.expiresAtMs - 10_000;
    if (qrStatus === 'idle' || (qrStatus === 'pending' && isStale)) {
      void createFreshQrSession();
    }
  }, [mode, qrStatus, qrSession, createFreshQrSession]);

  // Live countdown tick for active QR session
  useEffect(() => {
    if (mode !== 'qr' || qrStatus !== 'pending' || !qrSession) return;
    const updateRemaining = () => {
      const remaining = Math.max(0, Math.ceil((qrSession.expiresAtMs - Date.now()) / 1000));
      setQrSecondsLeft(remaining);
      if (remaining <= 0) {
        setQrStatus('expired');
      }
    };
    updateRemaining();
    const interval = window.setInterval(updateRemaining, 1000);
    return () => window.clearInterval(interval);
  }, [mode, qrStatus, qrSession]);

  // Poll server for QR sign-in approval using desktop-only pollSecret
  useEffect(() => {
    if (mode !== 'qr' || qrStatus !== 'pending' || !qrSession) return;
    let cancelled = false;
    const activeSessionId = qrSession.sessionId;
    const activePollSecret = qrSession.pollSecret;

    const pollOnce = async () => {
      try {
        const res = await fetch(
          `/api/auth/qr/session/${encodeURIComponent(activeSessionId)}`,
          {
            method: 'GET',
            headers: {
              'X-QR-Poll-Secret': activePollSecret,
            },
          }
        );
        if (cancelled) return;
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          status?: 'pending' | 'approved' | 'rejected' | 'expired';
          user?: AuthenticatedUser;
          token?: string;
          backend_verified?: boolean;
          error?: string;
        };
        if (!res.ok || !data.ok) {
          return;
        }
        if (data.status === 'approved' && data.user && data.token && data.backend_verified) {
          onAuthenticated(data.user, data.token, { viaQr: true });
        } else if (data.status === 'rejected') {
          setQrStatus('rejected');
          setError('Sign-in request was declined on the approving device.');
        } else if (data.status === 'expired') {
          setQrStatus('expired');
        }
      } catch {
        // Ignore transient poll errors; next tick retries
      }
    };

    const interval = window.setInterval(() => {
      void pollOnce();
    }, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [mode, qrStatus, qrSession, onAuthenticated]);

  const handleCopyQrLink = useCallback(async () => {
    if (!qrSession?.scanUrl) return;
    if (await copyText(qrSession.scanUrl, { silent: true })) {
      setCopiedQrLink(true);
      window.setTimeout(() => setCopiedQrLink(false), 2000);
    }
  }, [qrSession]);

  const switchMode = (next: AuthMode) => {
    setMode(next);
    setError(null);
    setNotice(null);
    setPassword('');
    setConfirmPassword('');
    setLinkToken('');
    setInviteInfo(null);
  };

  const postJson = async (url: string, body: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'ReturnsFraudConsole' },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { res, data };
  };

  const handleSpecialSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      // No self-service reset: the shop owner or platform administrator sends a one-time link.
      if (mode === 'forgot') {
        switchMode('signin');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (mode === 'reset') {
        const { res, data } = await postJson('/api/auth/password/reset', { token: linkToken, password });
        if (!res.ok || !data.ok) {
          setError(data.error ?? 'Unable to change the password.');
          return;
        }
        switchMode('signin');
        setNotice('Password changed. Sign in with your new password.');
        return;
      }
      // invite
      const check = validateRegistrationFields({
        userId,
        displayName,
        email: inviteInfo?.email ?? '',
        role: 'merchant_user',
        storeId: '',
        password,
        requestedScopes: [...ONBOARDING_READ_ONLY_SCOPES],
      });
      if (!check.ok) {
        setError(check.error);
        return;
      }
      const challenge = await requestBackendChallenge('register', check.normalizedUserId);
      if (!challenge.ok) {
        setError(challenge.error);
        return;
      }
      const { res, data } = await postJson('/api/auth/invitations/accept', {
        token: linkToken,
        userId: check.normalizedUserId,
        displayName: check.cleanDisplayName,
        password,
        verificationChallenge: challenge.challengeToken,
      });
      if (!res.ok || !data.ok || !data.user || !data.token) {
        setError(data.error ?? 'Unable to accept the invitation.');
        return;
      }
      onAuthenticated(data.user as AuthenticatedUser, data.token as string);
    } catch {
      setError('Something went wrong. Try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setNotice(null);

    if (mode === 'signup') {
      const requestedScopes = [...ONBOARDING_READ_ONLY_SCOPES];
      const check = validateRegistrationFields({
        userId,
        displayName,
        email,
        role: 'merchant_user',
        storeId: shopId,
        password,
        requestedScopes,
      });
      if (!check.ok) {
        setError(check.error);
        return;
      }
      if (!check.cleanStoreId) {
        setError('Enter your shop ID. Every account belongs to a shop.');
        return;
      }
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }

      setSubmitting(true);
      try {
        const challenge = await requestBackendChallenge('register', check.normalizedUserId);
        if (!challenge.ok) {
          setError(challenge.error);
          return;
        }

        const res = await fetch('/api/auth/register', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'ReturnsFraudConsole',
          },
          body: JSON.stringify({
            userId: check.normalizedUserId,
            displayName: check.cleanDisplayName,
            role: check.role,
            storeId: check.cleanStoreId,
            password,
            requestedScopes,
            verificationChallenge: challenge.challengeToken,
            email: check.cleanEmail,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          token?: string | null;
          user?: AuthenticatedUser;
          verification_required?: boolean;
          backend_verified?: boolean;
          error?: string;
        };
        if (!res.ok || !data.ok || !data.user) {
          setError(data.error ?? 'Unable to create account.');
          return;
        }

        if (data.verification_required || !data.backend_verified || !data.token) {
          setPassword('');
          setConfirmPassword('');
          redirectToVerificationEmail({
            accountIdentifier: check.normalizedUserId,
            displayName: check.cleanDisplayName,
            method: 'signup',
            message:
              'Your account was created and is waiting for administrator approval. You can sign in once it is approved.',
          });
          return;
        }

        onAuthenticated(data.user, data.token);
      } catch {
        setError('Unable to create account.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const trimmedId = userId.trim();
    if (!trimmedId || !password) {
      setError('Invalid credentials.');
      return;
    }

    setSubmitting(true);
    try {
      const challenge = await requestBackendChallenge('login', trimmedId);
      if (!challenge.ok) {
        setError(challenge.error);
        return;
      }

      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'ReturnsFraudConsole',
        },
        body: JSON.stringify({
          userId: trimmedId,
          password,
          verificationChallenge: challenge.challengeToken,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        token?: string;
        user?: AuthenticatedUser;
        verification_required?: boolean;
        backend_verified?: boolean;
        error?: string;
        account_status?: string | null;
        submitted_at?: string | number | null;
        password_change_required?: boolean;
        reset_token?: string | null;
      };
      if (!res.ok || !data.ok || !data.user || !data.token || !data.backend_verified) {
        if (data.password_change_required && data.reset_token) {
          setLinkToken(data.reset_token);
          setMode('reset');
          setPassword('');
          setConfirmPassword('');
          setNotice('You need to choose a new password before signing in.');
          return;
        }
        if (data.verification_required) {
          setPassword('');
          const when = data.submitted_at ? new Date(data.submitted_at).toLocaleDateString() : '';
          redirectToVerificationEmail({
            accountIdentifier: trimmedId,
            method: 'signin',
            message:
              data.account_status === 'rejected'
                ? 'Your account request was not approved. Contact the administrator if you think this is a mistake.'
                : `Your account is waiting for administrator approval${when ? ` (requested ${when})` : ''}. You will be able to sign in as soon as it is approved.`,
          });
          return;
        }
        setError(data.error ?? 'Invalid credentials.');
        return;
      }
      onAuthenticated(data.user, data.token);
    } catch {
      setError('Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  };

  const googleButtonRef = useRef<HTMLDivElement | null>(null);
  const onAuthenticatedRef = useRef(onAuthenticated);
  onAuthenticatedRef.current = onAuthenticated;

  const handleGoogleCredential = useCallback(async (idToken: string) => {
    setError(null);
    setNotice(null);
    setGoogleLoading(true);
    try {
      const verified = await verifyGoogleSessionWithBackend(idToken);
      onAuthenticatedRef.current(verified.user, verified.token);
    } catch (err) {
      if (err instanceof VerificationRequiredError) {
        redirectToVerificationEmail({
          accountIdentifier: err.accountIdentifier,
          displayName: err.displayName,
          method: 'google',
          message: err.message,
        });
        return;
      }
      setError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setGoogleLoading(false);
    }
  }, [redirectToVerificationEmail]);

  const showGoogleButton = !verificationRedirect;
  useEffect(() => {
    const container = googleButtonRef.current;
    if (!showGoogleButton || !container) return;
    let cancelled = false;
    renderGoogleSignInButton(container, (idToken) => {
      if (!cancelled) void handleGoogleCredential(idToken);
    }).catch((err) => {
      if (!cancelled) setError(err instanceof Error ? err.message : 'Google sign-in is unavailable.');
    });
    return () => {
      cancelled = true;
    };
  }, [showGoogleButton, handleGoogleCredential]);

  if (verificationRedirect) {
    const mailtoHref = buildVerificationMailtoHref({
      accountIdentifier: verificationRedirect.accountIdentifier,
      displayName: verificationRedirect.displayName,
      method: verificationRedirect.method,
    });
    return (
      <main className="min-h-screen bg-black text-neutral-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-6 space-y-4">
          <div className="flex justify-center mb-2">
            <TuduLogo size="md" />
          </div>

          <div className="space-y-1.5 text-center">
            <div className="inline-flex items-center justify-center w-9 h-9 rounded-md bg-black border border-neutral-800 mx-auto">
              <Mail size={16} className="text-pink-500" aria-hidden="true" />
            </div>
            <h1 className="font-display text-sm font-semibold text-white">
              Waiting for Approval
            </h1>
            <p className="text-xs text-neutral-400 leading-relaxed">
              {verificationRedirect.message}
            </p>
          </div>

          <div className="px-3 py-2.5 bg-black border border-neutral-800 rounded-md space-y-1 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-500">
                Account
              </span>
              <span className="font-mono text-neutral-200 truncate">
                {verificationRedirect.accountIdentifier}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-500">
                Verify Via
              </span>
              <span className="font-mono text-pink-400">
                Platform Administrator
              </span>
            </div>
          </div>

          <a
            href={mailtoHref}
            className="w-full h-10 inline-flex items-center justify-center gap-2 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 transition-colors"
          >
            <Mail size={14} aria-hidden="true" />
            <span>Request Verification via Email</span>
          </a>

          <button
            type="button"
            onClick={() => {
              setVerificationRedirect(null);
              setMode('signin');
            }}
            className="w-full h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer transition-colors"
          >
            <ArrowLeft size={12} aria-hidden="true" />
            <span>Back to Sign In</span>
          </button>
        </div>
      </main>
    );
  }

  return (
    <main ref={formRoot} className="min-h-screen bg-black text-neutral-100 flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-neutral-950 border border-neutral-800 rounded-lg p-6">
        <div className="flex justify-center mb-5">
          {onShowHome ? (
            <button type="button" onClick={onShowHome} title="Go to the home page" aria-label="Tudu home page" className="cursor-pointer">
              <TuduLogo size="md" />
            </button>
          ) : (
            <TuduLogo size="md" />
          )}
        </div>

        {pendingQrRequest && (
          <div className="mb-4 px-3 py-2.5 bg-black border border-neutral-700 rounded-md flex items-start gap-2.5">
            <Smartphone size={15} className="text-pink-500 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 text-xs">
              <div className="font-medium text-white">
                Approve QR Sign-In ·{' '}
                <span className="font-mono tracking-wider text-pink-400">
                  {pendingQrRequest.confirmCode}
                </span>
              </div>
              <p className="text-neutral-400 mt-0.5 leading-snug">
                Sign in below to confirm and unlock the requesting browser.
              </p>
            </div>
          </div>
        )}

        {(mode === 'signin' || mode === 'qr' || mode === 'signup') && (
        <div
          className="grid grid-cols-3 gap-1 p-1 bg-black border border-neutral-800 rounded-md"
          role="tablist"
          aria-label="Authentication mode"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signin'}
            onClick={() => switchMode('signin')}
            className={`py-1.5 text-xs font-semibold rounded-sm transition-colors cursor-pointer ${
              mode === 'signin'
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'qr'}
            onClick={() => switchMode('qr')}
            className={`py-1.5 inline-flex items-center justify-center gap-1 text-xs font-semibold rounded-sm transition-colors cursor-pointer ${
              mode === 'qr'
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            <QrCode size={12} aria-hidden="true" />
            <span>QR Code</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'signup'}
            onClick={() => switchMode('signup')}
            className={`py-1.5 text-xs font-semibold rounded-sm transition-colors cursor-pointer ${
              mode === 'signup'
                ? 'bg-white text-black'
                : 'text-neutral-400 hover:text-white'
            }`}
          >
            Create
          </button>
        </div>
        )}

        {notice && (
          <p role="status" className="mt-3 text-xs text-emerald-400">
            {notice}
          </p>
        )}

        {error && (
          <p role="alert" className="mt-3 text-xs text-red-400">
            {error}
          </p>
        )}

        {mode === 'forgot' || mode === 'reset' || mode === 'invite' ? (
          <form onSubmit={handleSpecialSubmit} className="mt-4 space-y-3">
            <h1 className="text-sm font-semibold text-white">
              {mode === 'forgot' ? 'Forgot your password?' : mode === 'reset' ? 'Choose a new password' : 'Set up your account'}
            </h1>
            {mode === 'invite' && inviteInfo && (
              <p className="text-xs text-neutral-400">
                You were invited as <span className="text-white">{inviteInfo.role.replace(/_/g, ' ')}</span> ({inviteInfo.email}). {inviteInfo.userId ? 'Your User ID is set below. Choose a password.' : 'Pick a User ID and password.'}
              </p>
            )}
            {mode === 'forgot' && (
              <div className="space-y-2 text-xs text-neutral-300 leading-relaxed">
                <p>Passwords are reset by your <span className="text-white">shop owner</span> (Store Manager) or the <span className="text-white">platform administrator</span>.</p>
                <p>Ask either of them to reset your password. They will send you a one-time link (valid for 30 minutes) where you choose a new password.</p>
                <p className="text-neutral-500">Signed up with Google? You have no password here: use Sign in with Google.</p>
              </div>
            )}
            {mode === 'invite' && (
              <>
                <div>
                  <label htmlFor="auth-inv-id" className="block text-xs font-medium text-neutral-400 mb-1">User ID</label>
                  <input id="auth-inv-id" type="text" required maxLength={USER_ID_MAX_LEN} value={userId} readOnly={Boolean(inviteInfo?.userId)} onChange={(e) => setUserId(e.target.value)} className="read-only:text-neutral-400 w-full h-10 px-3 text-sm font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
                  <p className="mt-1 text-[11px] text-neutral-500">{USER_ID_HELP}</p>
                </div>
                <div>
                  <label htmlFor="auth-inv-name" className="block text-xs font-medium text-neutral-400 mb-1">Name</label>
                  <input id="auth-inv-name" type="text" required maxLength={DISPLAY_NAME_MAX_LEN} value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
                </div>
              </>
            )}
            {(mode === 'reset' || mode === 'invite') && (
              <>
                <div>
                  <label htmlFor="auth-new-pw" className="block text-xs font-medium text-neutral-400 mb-1">New password</label>
                  <input id="auth-new-pw" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={PASSWORD_MIN_LEN} value={password} onChange={(e) => setPassword(e.target.value)} className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
                  <p className="mt-1 text-[11px] text-neutral-500">At least {PASSWORD_MIN_LEN} characters. Not a common or leaked password.</p>
                </div>
                <div>
                  <label htmlFor="auth-new-pw2" className="block text-xs font-medium text-neutral-400 mb-1">Confirm password</label>
                  <input id="auth-new-pw2" type={showPassword ? 'text' : 'password'} autoComplete="new-password" required minLength={PASSWORD_MIN_LEN} value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none" />
                </div>
              </>
            )}
            <button type="submit" disabled={submitting} className="w-full h-10 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer">
              {submitting ? 'Please wait...' : mode === 'forgot' ? 'Back to sign in' : mode === 'reset' ? 'Change password' : 'Create my account'}
            </button>
            {mode !== 'forgot' && (
              <button type="button" onClick={() => switchMode('signin')} className="w-full text-[11px] text-neutral-400 hover:text-white cursor-pointer">
                Back to sign in
              </button>
            )}
          </form>
        ) : mode === 'qr' ? (
          <div className="mt-4 space-y-4">
            <div className="flex flex-col items-center justify-center py-3 px-4 bg-black border border-neutral-800 rounded-md">
              {qrStatus === 'loading' || qrStatus === 'idle' ? (
                <div className="w-[196px] h-[196px] flex items-center justify-center text-xs font-mono text-neutral-500">
                  Generating QR...
                </div>
              ) : qrStatus === 'pending' && qrSession ? (
                <QrCodeDisplay
                  value={qrSession.scanUrl}
                  size={196}
                  label="Scan with your phone to sign in to Tudu"
                  fallbackMessage="Unable to render QR code. Click Refresh QR below."
                />
              ) : (
                <div className="w-[196px] h-[196px] flex flex-col items-center justify-center gap-3 text-center px-2">
                  <p className="text-xs text-neutral-400">
                    {qrStatus === 'rejected'
                      ? 'Sign-in request declined.'
                      : qrStatus === 'error'
                        ? 'Could not generate QR code.'
                        : 'QR code expired.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void createFreshQrSession()}
                    className="inline-flex items-center gap-1.5 h-8 px-3 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 cursor-pointer transition-colors"
                  >
                    <RefreshCw size={12} aria-hidden="true" />
                    <span>Generate New QR</span>
                  </button>
                </div>
              )}

              {qrSession && qrStatus === 'pending' && (
                <div className="mt-3 w-full pt-3 border-t border-neutral-800 flex items-center justify-between text-xs">
                  <div>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-500 block">
                      Verification Code
                    </span>
                    <span className="font-mono text-sm font-semibold tracking-[0.18em] text-white tabular-nums">
                      {qrSession.confirmCode}
                    </span>
                  </div>
                  <div className="text-right">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-neutral-500 block">
                      Expires In
                    </span>
                    <span className="font-mono text-xs text-neutral-300 tabular-nums">
                      {formatCountdown(qrSecondsLeft)}
                    </span>
                  </div>
                </div>
              )}
            </div>

            <ol className="text-xs text-neutral-400 space-y-1.5 leading-relaxed list-decimal list-inside">
              <li>Scan this QR code with your phone camera.</li>
              <li>
                Sign in on your phone and confirm code{' '}
                <span className="font-mono text-neutral-200">
                  {qrSession?.confirmCode ?? '------'}
                </span>{' '}
                to unlock this browser automatically.
              </li>
            </ol>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void createFreshQrSession()}
                disabled={qrStatus === 'loading'}
                className="h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
              >
                <RefreshCw
                  size={12}
                  className={qrStatus === 'loading' ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
                <span>Refresh QR</span>
              </button>
              <button
                type="button"
                onClick={() => void handleCopyQrLink()}
                disabled={!qrSession || qrStatus !== 'pending'}
                className="h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
              >
                {copiedQrLink ? (
                  <Check size={12} className="text-emerald-400" aria-hidden="true" />
                ) : (
                  <Copy size={12} aria-hidden="true" />
                )}
                <span>{copiedQrLink ? 'Copied' : 'Copy Link'}</span>
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-4 space-y-3">
            <div>
              <label
                htmlFor="auth-user-id"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                {mode === 'signin' ? 'User ID or email' : 'User ID'}
              </label>
              <input
                id="auth-user-id"
                type="text"
                autoComplete="username"
                required
                maxLength={USER_ID_MAX_LEN}
                value={userId}
                onChange={(e) => setUserId(e.target.value)}
                className="w-full h-10 px-3 text-sm font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors"
              />
            </div>

            {mode === 'signup' && (
              <p className="-mt-1 text-[11px] text-neutral-500">{USER_ID_HELP}</p>
            )}

            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-email" className="block text-xs font-medium text-neutral-400 mb-1">Email</label>
                <input id="auth-email" type="email" autoComplete="email" required maxLength={EMAIL_MAX_LEN} value={email} onChange={(e) => setEmail(e.target.value)} className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors" />
              </div>
            )}

            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-shop-id" className="block text-xs font-medium text-neutral-400 mb-1">Shop ID</label>
                <input id="auth-shop-id" type="text" autoComplete="organization" required maxLength={32} pattern="[A-Za-z0-9_\-]+" value={shopId} onChange={(e) => setShopId(e.target.value)} className="w-full h-10 px-3 text-sm font-mono bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors" />
                <p className="mt-1 text-[11px] text-neutral-500">The shop you work for. Ask your shop owner or the administrator if you don&apos;t know it.</p>
              </div>
            )}

            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-display-name"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  Name
                </label>
                <input
                  id="auth-display-name"
                  type="text"
                  autoComplete="name"
                  required
                  maxLength={DISPLAY_NAME_MAX_LEN}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-password"
                className="block text-xs font-medium text-neutral-400 mb-1"
              >
                Password
              </label>
              <div className="relative">
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                  required
                  minLength={PASSWORD_MIN_LEN}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="w-full h-10 pl-3 pr-10 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-neutral-500 hover:text-white cursor-pointer"
                >
                  {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
            </div>

            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  Confirm Password
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  minLength={PASSWORD_MIN_LEN}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  className="w-full h-10 px-3 text-sm bg-black border border-neutral-800 rounded-md text-white focus:border-neutral-400 focus:outline-none transition-colors"
                />
              </div>
            )}

            {mode === 'signin' && (
              <button type="button" onClick={() => switchMode('forgot')} className="text-[11px] text-neutral-400 hover:text-white cursor-pointer">
                Forgot password?
              </button>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-10 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer transition-colors"
            >
              {submitting
                ? mode === 'signin'
                  ? 'Verifying...'
                  : 'Creating Account...'
                : mode === 'signin'
                  ? 'Sign In'
                  : 'Create Account'}
            </button>
          </form>
        )}

        <div className="my-4 h-px bg-neutral-800" />

        <div className="flex flex-col items-center gap-2">
          <div ref={googleButtonRef} className="w-full flex justify-center min-h-[44px]" />
          {googleLoading && <p className="text-xs text-neutral-400">Verifying...</p>}
        </div>

        <div className="mt-4 pt-3 border-t border-neutral-800/80 text-center">
          <a
            href={buildVerificationMailtoHref({
              accountIdentifier: userId.trim() || undefined,
              displayName: displayName.trim() || undefined,
              method: mode === 'signup' ? 'signup' : 'signin',
            })}
            className="inline-flex items-center justify-center gap-1.5 text-[11px] text-neutral-400 hover:text-white transition-colors"
          >
            <Mail size={12} className="text-pink-500 shrink-0" aria-hidden="true" />
            <span>
              Merchant &amp; user verification ·{' '}
              <span className="text-neutral-200 underline underline-offset-2">
                Contact Administrator
              </span>
            </span>
          </a>
          <p className="mt-2 text-[11px] text-neutral-500">
            <a href="/privacy" className="hover:text-white underline underline-offset-2">Privacy Policy</a>
            {' · '}
            <a href="/terms" className="hover:text-white underline underline-offset-2">Terms of Service</a>
          </p>
        </div>
      </div>
    </main>
  );
}
