import { AgentPlatformBackend, getAI, type AI } from 'firebase/ai';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { initializeApp } from 'firebase/app';
import {
  browserSessionPersistence,
  initializeAuth,
  initializeRecaptchaConfig,
  onIdTokenChanged,
  signInWithEmailAndPassword,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import { initializeFirestore } from 'firebase/firestore';
import { getFunctions } from 'firebase/functions';
import { getStorage } from 'firebase/storage';
import { FirebaseWorkspaceRepository } from './repository';
import type { Teacher, WorkspaceRepository } from './types';

export interface Platform {
  auth: Auth;
  recaptchaReady: Promise<void>;
  repository: WorkspaceRepository;
  ai: () => AI;
  autoFinalize: boolean;
  benchmarkKey?: string;
}

const verifiedTeachers = new WeakMap<Auth, Teacher>();
let platform: Platform | null | undefined;
const ACCOUNT_DOMAIN = 'judges.gradewise.example';
const CREDENTIAL_FAILURE = 'Check the username or email and password provided by your administrator, then try again.';

function teacherEmail(identifier: string): string | null {
  const normalized = identifier.trim().toLowerCase();
  if (normalized.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return normalized;
  if (/^[a-z0-9][a-z0-9._-]{0,63}$/.test(normalized) && !normalized.endsWith('.') && !normalized.includes('..')) {
    return `${normalized}@${ACCOUNT_DOMAIN}`;
  }
  return null;
}

export function signInErrorMessage(error: unknown): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  if (code === 'auth/network-request-failed' || code === 'auth/timeout') {
    return 'Check your internet connection and try signing in again.';
  }
  if (typeof code === 'string' && (code.includes('recaptcha') || code === 'auth/captcha-check-failed' ||
      code === 'auth/missing-client-type' || code === 'auth/invalid-client-type')) {
    return 'The sign-in security check could not finish. Allow reCAPTCHA in your browser, reload the page, and try again.';
  }
  if (code === 'auth/too-many-requests') return 'Sign-in is temporarily limited. Wait a few minutes and try again.';
  return CREDENTIAL_FAILURE;
}

async function verifyTeacher(user: User | null): Promise<Teacher | null> {
  if (!user?.email || !user.emailVerified) return null;
  const token = await user.getIdTokenResult();
  if (token.claims.schoolTeacher !== true || token.claims.email_verified !== true
      || token.claims.email !== user.email || token.signInProvider !== 'password') return null;
  return {
    uid: user.uid, email: user.email, name: user.displayName || user.email,
    canViewActivity: token.claims.workspaceOrganizer === true,
  };
}

export function initializePlatform(): Platform | null {
  if (import.meta.env.MODE === 'pages' || import.meta.env.MODE === 'mobile') return null;
  if (platform !== undefined) return platform;

  const config = {
    apiKey: import.meta.env.VITE_FIREBASE_API_KEY?.trim(),
    authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN?.trim(),
    projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID?.trim(),
    storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET?.trim(),
    appId: import.meta.env.VITE_FIREBASE_APP_ID?.trim(),
  };
  const appCheckSiteKey = import.meta.env.VITE_RECAPTCHA_ENTERPRISE_SITE_KEY?.trim();
  if (!Object.values(config).every(Boolean) || !appCheckSiteKey) {
    platform = null;
    return platform;
  }

  const app = initializeApp(config, { automaticDataCollectionEnabled: false });
  if (import.meta.env.DEV && import.meta.env.VITE_APP_CHECK_DEBUG === 'true'
      && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname)) {
    Object.assign(globalThis, { FIREBASE_APPCHECK_DEBUG_TOKEN: true });
  }
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(appCheckSiteKey),
    isTokenAutoRefreshEnabled: true,
  });
  const auth = initializeAuth(app, { persistence: browserSessionPersistence });
  const requireTeacher = () => {
    const teacher = verifiedTeachers.get(auth);
    if (!teacher || auth.currentUser?.uid !== teacher.uid) {
      throw new Error('Sign in with your approved GradeWise account.');
    }
    return teacher.uid;
  };
  const region = import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION?.trim() || 'us-central1';
  const aiLocation = import.meta.env.VITE_FIREBASE_AI_LOCATION?.trim() || 'global';
  const benchmarkKey = import.meta.env.VITE_BENCHMARK_KEY?.trim();
  platform = {
    auth,
    recaptchaReady: initializeRecaptchaConfig(auth).catch(() => undefined),
    repository: new FirebaseWorkspaceRepository(
      initializeFirestore(app, { ignoreUndefinedProperties: true }), getStorage(app), getFunctions(app, region), requireTeacher,
    ),
    ai: () => {
      requireTeacher();
      return getAI(app, { backend: new AgentPlatformBackend(aiLocation) });
    },
    autoFinalize: import.meta.env.VITE_AUTO_FINALIZE_ALLOWED === true,
    ...(benchmarkKey ? { benchmarkKey } : {}),
  };
  return platform;
}

export async function signInTeacher(platform: Platform, identifier: string, password: string): Promise<void> {
  const email = teacherEmail(identifier);
  if (!email || !password) throw new Error(CREDENTIAL_FAILURE);
  await platform.recaptchaReady;
  const { user } = await signInWithEmailAndPassword(platform.auth, email, password);
  try {
    const teacher = await verifyTeacher(user);
    if (!teacher || platform.auth.currentUser?.uid !== teacher.uid) throw new Error(CREDENTIAL_FAILURE);
    verifiedTeachers.set(platform.auth, teacher);
  } catch (error) {
    if (platform.auth.currentUser?.uid === user.uid) {
      verifiedTeachers.delete(platform.auth);
      await signOut(platform.auth).catch(() => undefined);
    }
    throw error;
  }
}

export function watchTeacher(
  platform: Platform,
  callback: (teacher: Teacher | null) => void,
): () => void {
  let revision = 0;
  const unsubscribe = onIdTokenChanged(platform.auth, async (user) => {
    const attempt = ++revision;
    const teacher = await verifyTeacher(user).catch(() => null);
    if (attempt !== revision || (platform.auth.currentUser?.uid ?? null) !== (user?.uid ?? null)) return;
    if (teacher) verifiedTeachers.set(platform.auth, teacher);
    else verifiedTeachers.delete(platform.auth);
    callback(teacher);
  });
  return () => {
    revision += 1;
    unsubscribe();
  };
}
