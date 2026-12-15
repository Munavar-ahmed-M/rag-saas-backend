import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import type { Dependencies } from '../../common/dependencies.js';
import { createAuthController } from './auth.controller.js';

export function createPublicAuthRouter(deps: Dependencies) {
  const router = Router();
  const controller = createAuthController(deps);
  const authLimit = rateLimit({ windowMs: 15 * 60000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false });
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
