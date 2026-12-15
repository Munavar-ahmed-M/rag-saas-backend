import type { Request, Response, NextFunction } from 'express';
import type { Database } from '../../database/database.js';
import { AppError } from '../../common/errors.js';
import type { Config } from '../../config/env.js';
import { firebaseDenied, type FirebaseVerifier } from './firebase-auth.js';
import { digest } from './auth.security.js';

export type AuthenticatedUser = { id: string; email: string; display_name: string };
export const user = (res: Response) => res.locals.user as AuthenticatedUser;

export function createRequireAuth(db: Database, config: Config, firebase?: FirebaseVerifier) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'A valid Bearer session token is required');
    const result = await db.query(`SELECT u.id,u.email,u.display_name,u.firebase_uid,s.firebase_auth_time,s.id AS session_id FROM users u
      JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND s.revoked_at IS NULL`, [digest(match[1])]);
    if (!result.rows.length) throw new AppError(401, 'UNAUTHENTICATED', 'Session is invalid or expired');
    if (config.AUTH_PROVIDER === 'firebase') {
      const row = result.rows[0];
      if (!row.firebase_uid || !firebase || !row.firebase_auth_time) throw firebaseDenied();
      try {
        const account = await firebase.getUser(row.firebase_uid);
        if (account.disabled || !account.emailVerified || (account.tokensValidAfterTime && Number(row.firebase_auth_time)*1000 < Date.parse(account.tokensValidAfterTime))) throw firebaseDenied();
      } catch { throw firebaseDenied(); }
    }
    res.locals.user = result.rows[0];
    res.locals.sessionId = result.rows[0].session_id;
    next();
  };
}
