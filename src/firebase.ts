/**
 * Google sign-in (Firebase Authentication) only.
 *
 * All application data (users, shops, notes, audit trail, queue state ...) lives in
 * PostgreSQL behind the server API. Firestore is not used.
 *
 * Firebase Authentication is kept only to prove "this person controls this Google
 * account": the Google ID token is sent to the server (/api/auth/verify-google), which
 * checks it and issues the real session. The Firebase session is kept in memory, so
 * nothing is saved in the browser (a page refresh asks the person to sign in again).
 */
import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  browserPopupRedirectResolver,
  inMemoryPersistence,
  initializeAuth,
  signInWithPopup,
  signOut,
} from 'firebase/auth';
import type { User as FirebaseUser } from 'firebase/auth';
import type { AuthenticatedUser } from './engine/rbac';

// Firebase web settings come from the environment (VITE_FIREBASE_*), not from the code.
const env = import.meta.env;
const firebaseConfig = {
  projectId: String(env.VITE_FIREBASE_PROJECT_ID ?? ''),
  appId: String(env.VITE_FIREBASE_APP_ID ?? ''),
  apiKey: String(env.VITE_FIREBASE_API_KEY ?? ''),
  authDomain: String(env.VITE_FIREBASE_AUTH_DOMAIN ?? ''),
  storageBucket: String(env.VITE_FIREBASE_STORAGE_BUCKET ?? ''),
  messagingSenderId: String(env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? ''),
  measurementId: String(env.VITE_FIREBASE_MEASUREMENT_ID ?? ''),
};
if (!firebaseConfig.apiKey || !firebaseConfig.projectId) {
  console.error('Google sign-in is not configured: set the VITE_FIREBASE_* values in .env.');
}

const app = initializeApp(firebaseConfig);
export const auth = initializeAuth(app, {
  persistence: inMemoryPersistence,
  popupRedirectResolver: browserPopupRedirectResolver,
});
export const googleProvider = new GoogleAuthProvider();

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const BOOTSTRAPPED_ADMIN_EMAIL: string = String(env.VITE_ADMIN_EMAIL ?? '').trim().toLowerCase();

/** Opens the Google sign-in pop-up and returns the Google (Firebase) user. */
export async function signInWithGoogleFirebase(): Promise<FirebaseUser> {
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    return credential.user;
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (code === 'auth/popup-blocked') {
      throw new Error('The sign-in pop-up was blocked. Allow pop-ups for this site and try again.');
    }
    throw err;
  }
}

/** Kept for the existing start-up call; the pop-up flow needs no redirect result. */
export async function resolveGoogleRedirectResult(): Promise<void> {
  return;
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

/** Sends the Google ID token to the server, which verifies it and issues the session. */
export async function verifyGoogleSessionWithBackend(
  fbUser: FirebaseUser
): Promise<{ user: AuthenticatedUser; token: string }> {
  const idToken = await fbUser.getIdToken(true);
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
  if (data.verification_required) {
    throw new VerificationRequiredError({
      message:
        data.error ?? 'Merchant and user login requires administrator verification.',
      verificationEmail: BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase(),
      accountIdentifier: fbUser.email ?? fbUser.uid,
      displayName: fbUser.displayName || '',
    });
  }
  if (!res.ok || !data.ok || !data.backend_verified || !data.token || !data.user) {
    throw new Error(data.error ?? 'Backend verification failed for Google sign-in.');
  }
  return {
    token: data.token,
    user: {
      ...data.user,
      uid: fbUser.uid,
      email: fbUser.email ?? data.user.email,
      authSource: 'firebase_google',
      backendVerified: true,
      verificationStatus: 'verified',
    },
  };
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}
