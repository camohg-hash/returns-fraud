import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  KeyRound,
  LogOut,
  ShieldCheck,
  Smartphone,
} from 'lucide-react';
import type { AuthenticatedUser } from '../engine/rbac';
import { QrCodeDisplay } from './QrCodeDisplay';
import { TuduLogo } from './TuduLogo';
import { useToast } from '../toast';

interface MfaGateViewProps {
  user: AuthenticatedUser;
  token: string;
  signingOut: boolean;
  pendingQrRequest?: { sessionId: string; confirmCode: string } | null;
  onMfaCompleted: (verifiedUser: AuthenticatedUser, upgradedToken: string) => void;
  onSignOut: () => Promise<void>;
}

interface EnrollmentData {
  secret: string;
  otpauth_uri: string;
  issuer: string;
  account_name: string;
  period: number;
  digits: number;
}

export function MfaGateView({
  user,
  token,
  signingOut,
  pendingQrRequest = null,
  onMfaCompleted,
  onSignOut,
}: MfaGateViewProps) {
  const isEnrolling = !user.mfaEnabled;

  const [enrollment, setEnrollment] = useState<EnrollmentData | null>(null);
  const [loadingSetup, setLoadingSetup] = useState(isEnrolling);
  const [showManualKey, setShowManualKey] = useState(false);
  const [code, setCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useToast(error, 'error');
  const [copiedField, setCopiedField] = useState<'secret' | 'uri' | 'recovery' | null>(null);

  // After initial MFA enrollment succeeds, show single-use recovery codes before entering workspace
  const [pendingContinuation, setPendingContinuation] = useState<{
    user: AuthenticatedUser;
    token: string;
    recoveryCodes: string[];
  } | null>(null);

  const loadEnrollment = useCallback(async () => {
    if (!isEnrolling) return;
    setLoadingSetup(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/mfa/enroll', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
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
        period?: number;
        digits?: number;
        error?: string;
      };
      if (!res.ok || !data.ok || !data.secret || !data.otpauth_uri) {
        setError(data.error ?? 'Unable to initialize Google Authenticator setup.');
        return;
      }
      setEnrollment({
        secret: data.secret,
        otpauth_uri: data.otpauth_uri,
        issuer: data.issuer ?? 'Tudu',
        account_name: user.userId,
        period: data.period ?? 30,
        digits: data.digits ?? 6,
      });
    } catch {
      setError('Unable to reach MFA enrollment service.');
    } finally {
      setLoadingSetup(false);
    }
  }, [isEnrolling, token, user.userId]);

  useEffect(() => {
    if (isEnrolling) {
      void loadEnrollment();
    }
  }, [isEnrolling, loadEnrollment]);

  const handleCopy = async (field: 'secret' | 'uri' | 'recovery', text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const trimmed = code.trim();
    if (!trimmed) {
      setError('Enter your 6-digit Google Authenticator code.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const endpoint = isEnrolling ? '/api/auth/mfa/confirm' : '/api/auth/mfa/verify';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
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
        setError(data.error ?? 'Invalid authenticator code. Please try again.');
        return;
      }

      const verifiedUser: AuthenticatedUser = {
        ...user,
        ...data.user,
        mfaEnabled: true,
        mfaVerified: true,
      };

      if (isEnrolling && Array.isArray(data.recovery_codes) && data.recovery_codes.length > 0) {
        setPendingContinuation({
          user: verifiedUser,
          token: data.token,
          recoveryCodes: data.recovery_codes,
        });
        return;
      }

      onMfaCompleted(verifiedUser, data.token);
    } catch {
      setError('Unable to verify MFA code.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main className="min-h-screen bg-black text-neutral-100 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-neutral-950 border border-neutral-800 rounded-lg p-6">
        <div className="flex justify-center mb-5">
          <TuduLogo size="md" />
        </div>

        {pendingQrRequest && (
          <div className="mb-4 px-3 py-2.5 bg-black border border-neutral-700 rounded-md flex items-start gap-2.5">
            <Smartphone size={15} className="text-pink-500 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 text-xs">
              <div className="font-medium text-white">
                Pending QR Approval ·{' '}
                <span className="font-mono tracking-wider text-pink-400">
                  {pendingQrRequest.confirmCode}
                </span>
              </div>
              <p className="text-neutral-400 mt-0.5 leading-snug">
                Complete MFA below to approve sign-in for the requesting browser.
              </p>
            </div>
          </div>
        )}

        {pendingContinuation ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-400">
              <ShieldCheck size={16} aria-hidden="true" />
              <h1 className="font-display text-sm font-semibold text-white">
                Google Authenticator Activated
              </h1>
            </div>
            <p className="text-xs text-neutral-400 leading-relaxed">
              Save these 6 single-use recovery codes in a secure place. They are shown only once and
              can unlock your account if you lose access to your phone.
            </p>
            <div className="p-3 bg-black border border-neutral-800 rounded-md grid grid-cols-2 gap-2 font-mono text-xs text-neutral-200 tabular-nums">
              {pendingContinuation.recoveryCodes.map((rc) => (
                <div
                  key={rc}
                  className="px-2 py-1.5 bg-neutral-950 border border-neutral-800 rounded-xs text-center"
                >
                  {rc}
                </div>
              ))}
            </div>
            <button
              type="button"
              onClick={() =>
                void handleCopy('recovery', pendingContinuation.recoveryCodes.join('\n'))
              }
              className="w-full h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white cursor-pointer transition-colors"
            >
              {copiedField === 'recovery' ? <Check size={13} /> : <Copy size={13} />}
              <span>
                {copiedField === 'recovery' ? 'Recovery Codes Copied' : 'Copy Recovery Codes'}
              </span>
            </button>
            <button
              type="button"
              onClick={() =>
                onMfaCompleted(pendingContinuation.user, pendingContinuation.token)
              }
              className="w-full h-10 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 cursor-pointer transition-colors"
            >
              Continue to Platform
            </button>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                {isEnrolling ? (
                  <Smartphone size={15} className="text-neutral-300 shrink-0" aria-hidden="true" />
                ) : (
                  <KeyRound size={15} className="text-neutral-300 shrink-0" aria-hidden="true" />
                )}
                <h1 className="font-display text-sm font-semibold text-white">
                  {isEnrolling
                    ? 'Activate Google Authenticator on Your Phone'
                    : 'Google Authenticator Verification'}
                </h1>
              </div>
              <p className="text-xs text-neutral-400 leading-relaxed">
                {isEnrolling
                  ? 'Scan the QR code with the Google Authenticator app on your iPhone or Android device, then enter the 6-digit code below.'
                  : `Open Google Authenticator on your phone and enter the 6-digit code for ${user.displayName || user.userId}.`}
              </p>
            </div>

            {error && (
              <p role="alert" className="text-xs text-red-400">
                {error}
              </p>
            )}

            {isEnrolling && (
              <div className="space-y-3">
                {loadingSetup ? (
                  <div className="py-10 text-center text-xs font-mono text-neutral-500 bg-black border border-neutral-800 rounded-md">
                    Preparing Google Authenticator QR code...
                  </div>
                ) : enrollment ? (
                  <>
                    <div className="p-4 bg-black border border-neutral-800 rounded-md flex flex-col items-center gap-3">
                      <QrCodeDisplay
                        value={enrollment.otpauth_uri}
                        label={`Google Authenticator QR code for ${enrollment.account_name}`}
                        size={196}
                      />
                      <ol className="w-full text-[11px] text-neutral-400 space-y-1 list-decimal list-inside">
                        <li>
                          Open <span className="text-neutral-200">Google Authenticator</span> on
                          your phone.
                        </li>
                        <li>
                          Tap <span className="text-neutral-200">+</span> and choose{' '}
                          <span className="text-neutral-200">Scan a QR code</span>.
                        </li>
                        <li>
                          Enter the 6-digit code displayed for{' '}
                          <span className="font-mono text-neutral-200">{enrollment.issuer}</span>{' '}
                          below.
                        </li>
                      </ol>
                    </div>

                    <div className="border-t border-neutral-800/80 pt-2">
                      <button
                        type="button"
                        onClick={() => setShowManualKey((prev) => !prev)}
                        className="w-full flex items-center justify-between text-[11px] text-neutral-400 hover:text-neutral-200 cursor-pointer py-1"
                      >
                        <span>Can&apos;t scan? Enter setup key manually</span>
                        {showManualKey ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      </button>

                      {showManualKey && (
                        <div className="mt-2 p-3 bg-black border border-neutral-800 rounded-md space-y-2">
                          <div className="text-[11px] text-neutral-500">
                            Account:{' '}
                            <span className="font-mono text-neutral-300">
                              {enrollment.account_name}
                            </span>{' '}
                            · Time-based (30s)
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <code className="text-xs font-mono text-white break-all">
                              {enrollment.secret}
                            </code>
                            <button
                              type="button"
                              onClick={() => void handleCopy('secret', enrollment.secret)}
                              aria-label="Copy setup key"
                              className="p-1.5 text-neutral-400 hover:text-white border border-neutral-800 rounded-sm cursor-pointer shrink-0"
                            >
                              {copiedField === 'secret' ? <Check size={12} /> : <Copy size={12} />}
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleCopy('uri', enrollment.otpauth_uri)}
                            className="w-full h-8 inline-flex items-center justify-center gap-1.5 text-[11px] font-mono text-neutral-300 bg-neutral-950 border border-neutral-800 rounded-sm hover:border-neutral-600 hover:text-white cursor-pointer"
                          >
                            {copiedField === 'uri' ? <Check size={12} /> : <Copy size={12} />}
                            <span>
                              {copiedField === 'uri'
                                ? 'Copied otpauth URI'
                                : 'Copy otpauth:// URI'}
                            </span>
                          </button>
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <button
                    type="button"
                    onClick={() => void loadEnrollment()}
                    className="w-full h-9 text-xs text-neutral-200 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 cursor-pointer"
                  >
                    Retry Google Authenticator Setup
                  </button>
                )}
              </div>
            )}

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label
                  htmlFor="mfa-code-input"
                  className="block text-xs font-medium text-neutral-400 mb-1"
                >
                  {useRecoveryCode
                    ? 'Single-Use Recovery Code'
                    : '6-Digit Google Authenticator Code'}
                </label>
                <input
                  id="mfa-code-input"
                  type="text"
                  inputMode={useRecoveryCode ? 'text' : 'numeric'}
                  autoComplete="one-time-code"
                  required
                  maxLength={useRecoveryCode ? 12 : 6}
                  placeholder={useRecoveryCode ? 'XXXX-XXXX' : '000000'}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  className="w-full h-10 px-3 text-sm font-mono tracking-widest text-center bg-black border border-neutral-800 rounded-md text-white placeholder:text-neutral-600 focus:border-neutral-400 focus:outline-none tabular-nums"
                />
              </div>

              <button
                type="submit"
                disabled={submitting || (isEnrolling && !enrollment)}
                className="w-full h-10 text-xs font-semibold text-black bg-white rounded-md hover:bg-neutral-200 disabled:opacity-50 cursor-pointer transition-colors"
              >
                {submitting
                  ? 'Verifying...'
                  : isEnrolling
                    ? 'Activate Google Authenticator'
                    : 'Verify Code'}
              </button>
            </form>

            {!isEnrolling && (
              <button
                type="button"
                onClick={() => {
                  setUseRecoveryCode((prev) => !prev);
                  setCode('');
                  setError(null);
                }}
                className="w-full text-center text-[11px] text-neutral-400 hover:text-white cursor-pointer"
              >
                {useRecoveryCode
                  ? 'Use 6-digit authenticator code instead'
                  : 'Use a single-use recovery code'}
              </button>
            )}

            <div className="pt-2 border-t border-neutral-800">
              <button
                type="button"
                onClick={() => void onSignOut()}
                disabled={signingOut}
                className="w-full h-9 inline-flex items-center justify-center gap-1.5 text-xs font-medium text-neutral-300 bg-black border border-neutral-800 rounded-md hover:border-neutral-600 hover:text-white disabled:opacity-50 cursor-pointer transition-colors"
              >
                <LogOut size={13} aria-hidden="true" />
                <span>{signingOut ? 'Signing Out...' : 'Sign Out'}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}
