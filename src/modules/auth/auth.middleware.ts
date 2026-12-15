import type { Request, Response, NextFunction } from 'express';
import type { Database } from '../../database/database.js';
import { AppError } from '../../common/errors.js';
import { digest } from './auth.security.js';

export type AuthenticatedUser = { id: string; email: string; display_name: string };
export const user = (res: Response) => res.locals.user as AuthenticatedUser;

export function createRequireAuth(db: Database) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization ?? '');
    if (!match) throw new AppError(401, 'UNAUTHENTICATED', 'A valid Bearer session token is required');
    const result = await db.query(`SELECT u.id,u.email,u.display_name,s.id AS session_id FROM users u
      JOIN auth_sessions s ON s.user_id=u.id WHERE s.token_hash=$1 AND s.expires_at>now() AND s.revoked_at IS NULL`, [digest(match[1])]);
    if (!result.rows.length) throw new AppError(401, 'UNAUTHENTICATED', 'Session is invalid or expired');
    res.locals.user = result.rows[0];
    res.locals.sessionId = result.rows[0].session_id;
    next();
  };
}
