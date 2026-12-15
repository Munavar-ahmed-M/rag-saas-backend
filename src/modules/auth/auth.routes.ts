import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../common/errors.js';
import { createAuthService } from './auth.service.js';
import { hashPassword } from './auth.security.js';
import { firebaseDenied } from './firebase-auth.js';
import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Dependencies } from '../../common/dependencies.js';
import { createAuthController } from './auth.controller.js';

export function createPublicAuthRouter(deps: Dependencies) {
  const router = Router();
  const controller = createAuthController(deps);
  const authLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
  router.post('/auth/firebase', authLimit, async (req,res) => {
    if (deps.config.AUTH_PROVIDER !== 'firebase' || !deps.firebase) throw new AppError(404,'NOT_FOUND','Firebase authentication is not enabled');
    const {idToken} = z.object({idToken:z.string().min(1).max(12000)}).strict().parse(req.body);
    let claims;
    try { claims = await deps.firebase.verifyIdToken(idToken); } catch { throw firebaseDenied(); }
    if (!claims.email || !claims.email_verified) throw new AppError(403,'EMAIL_NOT_VERIFIED','Verify your email before signing in');
    if (Date.now()/1000 - claims.auth_time > 300) throw new AppError(401,'RECENT_LOGIN_REQUIRED','Sign in again to create a session');
    const existing = (await deps.db.query('SELECT id,email,display_name FROM users WHERE firebase_uid=$1',[claims.uid])).rows[0];
    let account = existing;
    if (!account) {
      const email = claims.email.toLowerCase();
      const hash = await hashPassword(randomUUID());
      await deps.db.query(`INSERT INTO users(email,password_hash,display_name,firebase_uid) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [email,hash,(claims.name ?? email.split('@')[0]).slice(0,160),claims.uid]);
      account = (await deps.db.query('SELECT id,email,display_name FROM users WHERE firebase_uid=$1',[claims.uid])).rows[0];
      if (!account) throw new AppError(409,'ACCOUNT_LINK_REQUIRED','An existing local account uses this email. Contact the administrator to migrate it securely.');
    }
    res.json({user:account,...await createAuthService(deps).issueSession(account.id,claims.auth_time)});
  });
  router.use(['/auth/register','/auth/login'], (_req,_res,next) => {
    if (deps.config.AUTH_PROVIDER === 'firebase') throw new AppError(403,'FIREBASE_REQUIRED','Sign in using Firebase');
    next();
  });
  router.post('/auth/register', authLimit, controller.register);
  router.post('/auth/login', authLimit, controller.login);
  return router;
}

export function createProtectedAuthRouter(deps: Dependencies) {
  const router = Router();
  const controller = createAuthController(deps);
  router.get('/me', controller.me);
  router.post('/auth/logout', controller.logout);
  return router;
}
