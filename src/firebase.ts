import { AgentPlatformBackend, getAI, type AI } from 'firebase/ai';
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from 'firebase/app-check';
import { initializeApp } from 'firebase/app';
import {
  browserPopupRedirectResolver,
  browserSessionPersistence,
  GoogleAuthProvider,
  initializeAuth,
  onIdTokenChanged,
  signInWithPopup,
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
  repository: WorkspaceRepository;
  ai: () => AI;
  autoFinalize: boolean;
  benchmarkKey?: string;
}

const verifiedTeachers = new WeakMap<Auth, Teacher>();
let platform: Platform | null | undefined;

async function verifyTeacher(user: User | null): Promise<Teacher | null> {
  if (!user?.email || !user.emailVerified) return null;
  const token = await user.getIdTokenResult();
  if (token.claims.schoolTeacher !== true || token.claims.email_verified !== true
      || token.claims.email !== user.email || token.signInProvider !== 'google.com') return null;
  return { uid: user.uid, email: user.email, name: user.displayName || user.email };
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
  const auth = initializeAuth(app, {
    persistence: browserSessionPersistence,
    popupRedirectResolver: browserPopupRedirectResolver,
  });
  const requireTeacher = () => {
    const teacher = verifiedTeachers.get(auth);
    if (!teacher || auth.currentUser?.uid !== teacher.uid) {
      throw new Error('Sign in with your approved school Google account.');
    }
    return teacher.uid;
  };
  const region = import.meta.env.VITE_FIREBASE_FUNCTIONS_REGION?.trim() || 'us-central1';
  const aiLocation = import.meta.env.VITE_FIREBASE_AI_LOCATION?.trim() || 'global';
  const benchmarkKey = import.meta.env.VITE_BENCHMARK_KEY?.trim();
  platform = {
    auth,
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

export async function signInTeacher(platform: Platform): Promise<void> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const { user } = await signInWithPopup(platform.auth, provider);
  const teacher = await verifyTeacher(user);
  if (!teacher || platform.auth.currentUser?.uid !== teacher.uid) {
    if (platform.auth.currentUser?.uid === user.uid) await signOut(platform.auth);
    throw new Error('This Google account does not have access to the school workspace.');
  }
  verifiedTeachers.set(platform.auth, teacher);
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
