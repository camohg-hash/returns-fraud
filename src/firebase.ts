import { initializeApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  getAuth,
  getRedirectResult,
  signInWithEmailAndPassword,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  updateProfile,
} from 'firebase/auth';
import type { User as FirebaseUser } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  getFirestore,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import firebaseConfig from '../firebase-applet-config.json';
import type {
  AccountStatus,
  AuthenticatedUser,
  DataAccessScope,
  MerchantOnboardingRecord,
  OnboardingReadOnlyScope,
  RbacAuditRecord,
  UserRole,
} from './engine/rbac';
import {
  DISPLAY_NAME_MAX_LEN,
  MERCHANT_NAME_MAX_LEN,
  ONBOARDING_READ_ONLY_SCOPES,
  STORE_DOMAIN_MAX_LEN,
  STORE_ID_MAX_LEN,
  USER_ID_MAX_LEN,
  enforceMerchantOnboardingScopes,
  getScopesForRole,
  isExemptOperationalRole,
  isOnboardingReadOnlyScope,
  isValidAccountStatus,
  isValidRole,
  normalizeUserId,
  userIdToSyntheticEmail,
} from './engine/rbac';
import {
  isValidNoteCategory,
  validateReturnNoteInput,
  type ReturnNoteCategory,
  type ReturnRequestNote,
} from './engine/models';

const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
export const auth = getAuth(app);
export const googleProvider = new GoogleAuthProvider();

export const FIREBASE_PROJECT_ID = firebaseConfig.projectId;
export const BOOTSTRAPPED_ADMIN_EMAIL = 'Camohg@gmail.com';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection(): Promise<void> {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
void testConnection();

function sanitizeUserIdFromEmail(email: string | null | undefined, uid: string): string {
  const prefix = (email ?? '').split('@')[0] ?? '';
  const cleaned = prefix.replace(/[^a-zA-Z0-9._-]/g, '').toLowerCase();
  if (cleaned.length >= 3) {
    return cleaned.slice(0, USER_ID_MAX_LEN);
  }
  return `usr_${uid.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12)}`.slice(0, USER_ID_MAX_LEN);
}

function timestampToIso(value: unknown): string {
  if (
    value &&
    typeof value === 'object' &&
    'toDate' in value &&
    typeof (value as { toDate: () => Date }).toDate === 'function'
  ) {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'string') return value;
  return new Date().toISOString();
}

function parseScopesForRole(rawScopes: unknown, role: UserRole): DataAccessScope[] {
  if (Array.isArray(rawScopes) && rawScopes.length > 0) {
    const valid = rawScopes.filter((s): s is DataAccessScope => typeof s === 'string');
    if (role === 'merchant_user') {
      const readOnly = valid.filter(isOnboardingReadOnlyScope);
      return readOnly.length > 0 ? readOnly : [...ONBOARDING_READ_ONLY_SCOPES];
    }
    if (valid.length > 0) return valid;
  }
  return getScopesForRole(role);
}

function isBootstrappedAdminUser(fbUser: FirebaseUser): boolean {
  return (
    Boolean(fbUser.emailVerified) &&
    fbUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase()
  );
}

export async function loadOrProvisionFirebaseUserProfile(
  fbUser: FirebaseUser,
  options?: {
    preferredUserId?: string;
    preferredDisplayName?: string;
    preferredRole?: UserRole;
    preferredStoreId?: string;
    authProvider?: 'google' | 'password';
  }
): Promise<AuthenticatedUser> {
  const profilePath = `users/${fbUser.uid}`;
  const privatePath = `users/${fbUser.uid}/private/account`;
  const isAdminUser = isBootstrappedAdminUser(fbUser);

  try {
    const snap = await getDoc(doc(db, 'users', fbUser.uid));
    if (snap.exists()) {
      const data = snap.data() as Record<string, unknown>;
      const role: UserRole = isValidRole(data.role)
        ? data.role
        : isAdminUser
          ? 'fraud_analyst'
          : 'merchant_user';
      const status: AccountStatus = isValidAccountStatus(data.status)
        ? data.status
        : 'active';
      return {
        uid: fbUser.uid,
        userId:
          typeof data.userId === 'string'
            ? data.userId
            : sanitizeUserIdFromEmail(fbUser.email, fbUser.uid),
        displayName:
          typeof data.displayName === 'string'
            ? data.displayName
            : fbUser.displayName ?? 'Workspace Operator',
        role,
        scopes: parseScopesForRole(data.scopes, role),
        storeId: typeof data.storeId === 'string' ? data.storeId : '',
        status,
        authSource: options?.authProvider === 'password' ? 'firebase_password' : 'firebase_google',
        email: fbUser.email ?? undefined,
        createdAt: timestampToIso(data.createdAt),
        updatedAt: timestampToIso(data.updatedAt),
        isAdmin: isAdminUser,
      };
    }
  } catch (error) {
    if (fbUser.emailVerified) {
      handleFirestoreError(error, OperationType.GET, profilePath);
    }
  }

  const userId = normalizeUserId(
    options?.preferredUserId ?? sanitizeUserIdFromEmail(fbUser.email, fbUser.uid)
  ).slice(0, USER_ID_MAX_LEN);
  const displayName = (
    options?.preferredDisplayName?.trim() ||
    fbUser.displayName?.trim() ||
    userId
  ).slice(0, DISPLAY_NAME_MAX_LEN);
  const storeId = (options?.preferredStoreId ?? '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, STORE_ID_MAX_LEN);

  // Per Firestore security rules: non-admin self-registration is strictly locked to merchant_user
  // with read-only onboarding scopes; bootstrapped admin initializes as fraud_analyst.
  const initialRole: UserRole = isAdminUser
    ? options?.preferredRole ?? 'fraud_analyst'
    : 'merchant_user';
  const initialScopes = getScopesForRole(initialRole);
  const authProvider = options?.authProvider ?? 'google';

  if (fbUser.emailVerified) {
    try {
      const batch = writeBatch(db);
      batch.set(doc(db, 'users', fbUser.uid), {
        uid: fbUser.uid,
        userId,
        displayName: displayName.length >= 2 ? displayName : `${displayName} Op`,
        role: initialRole,
        scopes: initialScopes,
        storeId,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      batch.set(doc(db, 'users', fbUser.uid, 'private', 'account'), {
        uid: fbUser.uid,
        email: fbUser.email ?? userIdToSyntheticEmail(userId),
        authProvider,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `${profilePath} + ${privatePath}`);
    }
  }

  const nowIso = new Date().toISOString();
  return {
    uid: fbUser.uid,
    userId,
    displayName,
    role: initialRole,
    scopes: initialScopes,
    storeId,
    status: 'active',
    authSource: authProvider === 'password' ? 'firebase_password' : 'firebase_google',
    email: fbUser.email ?? undefined,
    createdAt: nowIso,
    updatedAt: nowIso,
    isAdmin: isAdminUser,
  };
}

export async function signInWithGoogleFirebase(): Promise<AuthenticatedUser | null> {
  try {
    const credential = await signInWithPopup(auth, googleProvider);
    return loadOrProvisionFirebaseUserProfile(credential.user, {
      authProvider: 'google',
    });
  } catch (err) {
    const code =
      err && typeof err === 'object' && 'code' in err
        ? String((err as { code?: unknown }).code)
        : '';
    if (
      code === 'auth/popup-blocked' ||
      code === 'auth/operation-not-supported-in-this-environment'
    ) {
      await signInWithRedirect(auth, googleProvider);
      return null;
    }
    throw err;
  }
}

export async function resolveGoogleRedirectResult(): Promise<void> {
  await getRedirectResult(auth).catch(() => {});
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

export async function verifyGoogleSessionWithBackend(
  fbUser: FirebaseUser,
  firestoreProfile: AuthenticatedUser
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
      accountIdentifier: fbUser.email ?? firestoreProfile.userId,
      displayName: firestoreProfile.displayName || fbUser.displayName || '',
    });
  }
  if (!res.ok || !data.ok || !data.backend_verified || !data.token || !data.user) {
    throw new Error(data.error ?? 'Backend verification failed for Google sign-in.');
  }
  return {
    token: data.token,
    user: {
      ...firestoreProfile,
      ...data.user,
      uid: fbUser.uid,
      displayName: firestoreProfile.displayName || data.user.displayName,
      email: fbUser.email ?? data.user.email,
      authSource: 'firebase_google',
      backendVerified: true,
      verificationStatus: 'verified',
    },
  };
}

export async function registerWithFirebasePassword(params: {
  userId: string;
  displayName: string;
  password: string;
  role: UserRole;
  storeId: string;
}): Promise<AuthenticatedUser> {
  const email = userIdToSyntheticEmail(params.userId);
  const credential = await createUserWithEmailAndPassword(auth, email, params.password);
  await updateProfile(credential.user, { displayName: params.displayName });
  return loadOrProvisionFirebaseUserProfile(credential.user, {
    preferredUserId: params.userId,
    preferredDisplayName: params.displayName,
    preferredRole: params.role,
    preferredStoreId: params.storeId,
    authProvider: 'password',
  });
}

export async function signInWithFirebasePassword(params: {
  userId: string;
  password: string;
}): Promise<AuthenticatedUser> {
  const email = userIdToSyntheticEmail(params.userId);
  const credential = await signInWithEmailAndPassword(auth, email, params.password);
  return loadOrProvisionFirebaseUserProfile(credential.user, {
    preferredUserId: params.userId,
    authProvider: 'password',
  });
}

export async function signOutFirebase(): Promise<void> {
  await signOut(auth);
}

export async function listFirestoreUsers(
  currentUser: AuthenticatedUser
): Promise<AuthenticatedUser[]> {
  if (!auth.currentUser) return [];
  const path = 'users';
  try {
    const q = currentUser.isAdmin
      ? query(collection(db, path), limit(100))
      : query(collection(db, path), where('uid', '==', currentUser.uid), limit(1));
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as Record<string, unknown>;
      const role: UserRole = isValidRole(data.role) ? data.role : 'merchant_user';
      return {
        uid: String(data.uid ?? d.id),
        userId: String(data.userId ?? d.id),
        displayName: String(data.displayName ?? 'Operator'),
        role,
        scopes: parseScopesForRole(data.scopes, role),
        storeId: typeof data.storeId === 'string' ? data.storeId : '',
        status: isValidAccountStatus(data.status) ? data.status : 'active',
        authSource: 'firebase_google',
        createdAt: timestampToIso(data.createdAt),
        updatedAt: timestampToIso(data.updatedAt),
        isAdmin: d.id === currentUser.uid ? currentUser.isAdmin : false,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function updateFirestoreUserRole(params: {
  targetUid: string;
  role: UserRole;
  status: AccountStatus;
}): Promise<void> {
  const path = `users/${params.targetUid}`;
  try {
    await updateDoc(doc(db, 'users', params.targetUid), {
      role: params.role,
      scopes: getScopesForRole(params.role),
      status: params.status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function createFirestoreMerchantOnboarding(params: {
  actor: AuthenticatedUser;
  merchantName: string;
  storeDomain: string;
  platform: MerchantOnboardingRecord['platform'];
  requestedScopes: string[];
}): Promise<MerchantOnboardingRecord> {
  if (!auth.currentUser || !auth.currentUser.emailVerified) {
    throw new Error('Verified Firebase session required for Firestore merchant onboarding.');
  }
  const scopeCheck = enforceMerchantOnboardingScopes(params.requestedScopes);
  if (!scopeCheck.ok) {
    throw new Error(scopeCheck.error);
  }
  const onboardingId = `mch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  const path = `merchantOnboardings/${onboardingId}`;
  const cleanName = params.merchantName.trim().slice(0, MERCHANT_NAME_MAX_LEN);
  const cleanDomain = params.storeDomain.trim().toLowerCase().slice(0, STORE_DOMAIN_MAX_LEN);
  try {
    await setDoc(doc(db, 'merchantOnboardings', onboardingId), {
      onboardingId,
      merchantName: cleanName,
      storeDomain: cleanDomain,
      platform: params.platform,
      scopes: scopeCheck.scopes,
      createdByUid: auth.currentUser.uid,
      createdByUserId: params.actor.userId.slice(0, USER_ID_MAX_LEN),
      status: 'active',
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
  return {
    onboardingId,
    merchantName: cleanName,
    storeDomain: cleanDomain,
    platform: params.platform,
    scopes: scopeCheck.scopes,
    createdByUserId: params.actor.userId,
    createdByRole: params.actor.role,
    status: 'active',
    createdAt: new Date().toISOString(),
  };
}

export async function listFirestoreMerchantOnboardings(
  currentUser: AuthenticatedUser
): Promise<MerchantOnboardingRecord[]> {
  if (!auth.currentUser) return [];
  const path = 'merchantOnboardings';
  try {
    const q = currentUser.isAdmin
      ? query(collection(db, path), limit(50))
      : query(collection(db, path), where('createdByUid', '==', currentUser.uid), limit(50));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        const rawScopes = Array.isArray(data.scopes)
          ? (data.scopes.filter(isOnboardingReadOnlyScope) as OnboardingReadOnlyScope[])
          : [...ONBOARDING_READ_ONLY_SCOPES];
        return {
          onboardingId: String(data.onboardingId ?? d.id),
          merchantName: String(data.merchantName ?? ''),
          storeDomain: String(data.storeDomain ?? ''),
          platform: (typeof data.platform === 'string'
            ? data.platform
            : 'shopify') as MerchantOnboardingRecord['platform'],
          scopes: rawScopes.length > 0 ? rawScopes : [...ONBOARDING_READ_ONLY_SCOPES],
          createdByUserId: String(data.createdByUserId ?? ''),
          createdByRole: currentUser.role,
          status: 'active' as const,
          createdAt: timestampToIso(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function appendFirestoreRbacAudit(params: {
  actor: AuthenticatedUser;
  action: RbacAuditRecord['action'];
  targetId: string;
  summary: string;
}): Promise<void> {
  if (!auth.currentUser || !auth.currentUser.emailVerified) return;
  const eventId = `evt_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `rbacAudit/${eventId}`;
  try {
    await setDoc(doc(db, 'rbacAudit', eventId), {
      eventId,
      actorUid: auth.currentUser.uid,
      actorUserId: params.actor.userId.slice(0, USER_ID_MAX_LEN),
      actorRole: params.actor.role,
      action: params.action,
      targetId: params.targetId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 128) || 'workspace',
      summary: params.summary.slice(0, 240),
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listFirestoreRbacAudit(
  currentUser: AuthenticatedUser
): Promise<RbacAuditRecord[]> {
  if (!auth.currentUser) return [];
  const path = 'rbacAudit';
  try {
    const q = currentUser.isAdmin
      ? query(collection(db, path), orderBy('createdAt', 'desc'), limit(50))
      : query(
          collection(db, path),
          where('actorUid', '==', currentUser.uid),
          limit(50)
        );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          eventId: String(data.eventId ?? d.id),
          actorUid: String(data.actorUid ?? ''),
          actorUserId: String(data.actorUserId ?? ''),
          actorRole: isValidRole(data.actorRole) ? data.actorRole : 'merchant_user',
          action: (typeof data.action === 'string'
            ? data.action
            : 'sign_in') as RbacAuditRecord['action'],
          targetId: String(data.targetId ?? ''),
          summary: String(data.summary ?? ''),
          createdAt: timestampToIso(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function createFirestoreReturnNote(params: {
  actor: AuthenticatedUser;
  requestId: string;
  content: string;
  category?: ReturnNoteCategory;
}): Promise<ReturnRequestNote> {
  if (!auth.currentUser || !auth.currentUser.emailVerified) {
    throw new Error('Verified Firebase session is required to persist analyst notes.');
  }
  if (!isExemptOperationalRole(params.actor.role)) {
    throw new Error('Only operational roles (Fraud Analyst, Store Manager, Customer Support) can add notes.');
  }
  const validated = validateReturnNoteInput({
    requestId: params.requestId,
    content: params.content,
    category: params.category,
  });
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const noteId = `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const path = `returnNotes/${noteId}`;
  const authorName = params.actor.displayName.trim().slice(0, DISPLAY_NAME_MAX_LEN) || 'Analyst';
  const authorUserId = params.actor.userId.slice(0, USER_ID_MAX_LEN);
  const nowIso = new Date().toISOString();

  try {
    await setDoc(doc(db, 'returnNotes', noteId), {
      noteId,
      requestId: validated.requestId,
      authorUid: auth.currentUser.uid,
      authorUserId,
      authorName,
      authorRole: params.actor.role,
      category: validated.category,
      content: validated.content,
      createdAt: serverTimestamp(),
    });
    return {
      noteId,
      requestId: validated.requestId,
      authorUid: auth.currentUser.uid,
      authorUserId,
      authorName,
      authorRole: params.actor.role,
      category: validated.category,
      content: validated.content,
      createdAt: nowIso,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function listFirestoreReturnNotes(
  currentUser: AuthenticatedUser
): Promise<ReturnRequestNote[]> {
  if (!auth.currentUser) return [];
  const path = 'returnNotes';
  try {
    const q = currentUser.isAdmin
      ? query(collection(db, path), limit(200))
      : query(collection(db, path), where('authorUid', '==', currentUser.uid), limit(200));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data() as Record<string, unknown>;
        return {
          noteId: String(data.noteId ?? d.id),
          requestId: String(data.requestId ?? ''),
          authorUid: String(data.authorUid ?? ''),
          authorUserId: String(data.authorUserId ?? ''),
          authorName: String(data.authorName ?? 'Analyst'),
          authorRole: typeof data.authorRole === 'string' ? data.authorRole : 'fraud_analyst',
          category: isValidNoteCategory(data.category) ? data.category : 'general',
          content: String(data.content ?? ''),
          createdAt: timestampToIso(data.createdAt),
        };
      })
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
