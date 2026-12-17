/**
 * Google sign-in without Firebase.
 *
 * Google's own sign-in button (Google Identity Services) gives the browser a signed Google
 * ID token. The token is sent to the server (/api/auth/verify-google), which checks Google's
 * signature, the audience (our Client ID) and the verified email, then issues the real
 * session. Nothing is stored in the browser.
 */
import type { AuthenticatedUser } from './engine/rbac';

export const GOOGLE_CLIENT_ID: string = String(import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
export const BOOTSTRAPPED_ADMIN_EMAIL: string = String(import.meta.env.VITE_ADMIN_EMAIL ?? '')
  .trim()
  .toLowerCase();

interface GoogleIdentity {
  accounts: {
    id: {
      initialize: (config: {
        client_id: string;
        callback: (response: { credential?: string }) => void;
        auto_select?: boolean;
        cancel_on_tap_outside?: boolean;
      }) => void;
      renderButton: (parent: HTMLElement, options: Record<string, unknown>) => void;
      disableAutoSelect: () => void;
    };
  };
}

declare global {
  interface Window {
    google?: GoogleIdentity;
  }
}

let scriptPromise: Promise<void> | null = null;

function loadGoogleScript(): Promise<void> {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptPromise = null;
      reject(new Error('Could not load Google sign-in. Check your internet connection.'));
    };
    document.head.appendChild(script);
  });
  return scriptPromise;
}

/** Draws Google's official "Sign in with Google" button inside `container`. */
export async function renderGoogleSignInButton(
  container: HTMLElement,
  onCredential: (idToken: string) => void
): Promise<void> {
  if (!GOOGLE_CLIENT_ID) {
    throw new Error('Google sign-in is not configured: set VITE_GOOGLE_CLIENT_ID in .env.');
  }
  await loadGoogleScript();
  const gsi = window.google!.accounts.id;
  gsi.initialize({
    client_id: GOOGLE_CLIENT_ID,
    auto_select: false,
    cancel_on_tap_outside: true,
    callback: (response) => {
      if (response.credential) onCredential(response.credential);
    },
  });
  container.innerHTML = '';
  gsi.renderButton(container, {
    type: 'standard',
    theme: 'filled_black',
    size: 'large',
    text: 'signin_with',
    shape: 'rectangular',
    width: Math.max(200, Math.min(400, container.clientWidth || 320)),
  });
}

/** Tells Google not to sign this person in again automatically. Used on sign-out. */
export function disableGoogleAutoSignIn(): void {
  try {
    window.google?.accounts?.id.disableAutoSelect();
  } catch {
    // Google's script was never loaded: nothing to do
  }
}

export class VerificationRequiredError extends Error {
  readonly verificationEmail: string;
  readonly accountIdentifier: string;
  readonly displayName: string;

  constructor(params: {
    message: string;
    verificationEmail: string;
    accountIdentifier: string;
    displayName: string;
  }) {
    super(params.message);
    this.name = 'VerificationRequiredError';
    this.verificationEmail = params.verificationEmail;
    this.accountIdentifier = params.accountIdentifier;
    this.displayName = params.displayName;
  }
}

/** Reads name and email from the token for display only. The server does the real check. */
function readTokenProfile(idToken: string): { email: string; name: string; sub: string } {
  try {
    const payload = JSON.parse(
      atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
    ) as { email?: unknown; name?: unknown; sub?: unknown };
    return {
      email: typeof payload.email === 'string' ? payload.email : '',
      name: typeof payload.name === 'string' ? payload.name : '',
      sub: typeof payload.sub === 'string' ? payload.sub : '',
    };
  } catch {
    return { email: '', name: '', sub: '' };
  }
}

/** Sends the Google ID token to the server, which verifies it and issues the session. */
export async function verifyGoogleSessionWithBackend(
  idToken: string
): Promise<{ user: AuthenticatedUser; token: string }> {
  const res = await fetch('/api/auth/verify-google', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
      'X-Requested-With': 'ReturnsFraudConsole',
    },
    body: JSON.stringify({ idToken }),
  });
  const data = (await res.json().catch(() => ({}))) as {
    ok?: boolean;
    token?: string;
    user?: AuthenticatedUser;
    backend_verified?: boolean;
    verification_required?: boolean;
    verification_email?: string;
    error?: string;
  };
  const profile = readTokenProfile(idToken);
  if (data.verification_required) {
    throw new VerificationRequiredError({
      message: data.error ?? 'Merchant and user login requires administrator verification.',
      verificationEmail: (data.verification_email || BOOTSTRAPPED_ADMIN_EMAIL).toLowerCase(),
      accountIdentifier: profile.email || profile.sub,
      displayName: profile.name,
    });
  }
  if (!res.ok || !data.ok || !data.backend_verified || !data.token || !data.user) {
    throw new Error(data.error ?? 'Backend verification failed for Google sign-in.');
  }
  return {
    token: data.token,
    user: {
      ...data.user,
      authSource: 'google',
      backendVerified: true,
      verificationStatus: 'verified',
    },
  };
}
