import { getApps, initializeApp, cert, applicationDefault } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import type { Config } from '../../config/env.js';
import { AppError } from '../../common/errors.js';
export interface FirebaseIdentity { uid: string; email?: string; email_verified?: boolean; name?: string; auth_time: number }
export interface FirebaseVerifier {
  verifyIdToken(token: string): Promise<FirebaseIdentity>;
  getUser(uid: string): Promise<{ disabled: boolean; emailVerified: boolean; tokensValidAfterTime?: string }>;
}
export function firebaseVerifier(config: Config): FirebaseVerifier {
  if (!config.FIREBASE_PROJECT_ID) throw new Error('FIREBASE_PROJECT_ID is required for Firebase authentication');
  if (process.env.FIREBASE_AUTH_EMULATOR_HOST && process.env.NODE_ENV === 'production') throw new Error('Firebase Auth emulator must not be used in production');
  const existing = getApps().find(app => app.name === 'groundwork-auth');
  const app = existing ?? initializeApp({projectId: config.FIREBASE_PROJECT_ID,
    credential: config.FIREBASE_SERVICE_ACCOUNT_JSON ? cert(JSON.parse(config.FIREBASE_SERVICE_ACCOUNT_JSON)) : applicationDefault()}, 'groundwork-auth');
  const auth = getAuth(app);
  return { verifyIdToken: token => auth.verifyIdToken(token, true), getUser: uid => auth.getUser(uid) };
}
export const firebaseDenied = () => new AppError(401, 'UNAUTHENTICATED', 'Firebase credentials are invalid, expired, revoked or unavailable');
