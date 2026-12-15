import type { Request, Response } from 'express';
import type { Dependencies } from '../../common/dependencies.js';
import { createAuthService } from './auth.service.js';
import { registerSchema, loginSchema } from './auth.schemas.js';
import { user } from './auth.middleware.js';

/** Translate HTTP inputs/outputs; account and session logic lives in the service. */
export function createAuthController(deps: Dependencies) {
  const service = createAuthService(deps);
  return {
    async register(req: Request, res: Response) {
      res.status(201).json(await service.register(registerSchema.parse(req.body)));
    },
    async login(req: Request, res: Response) {
      res.json(await service.login(loginSchema.parse(req.body)));
    },
    me(_req: Request, res: Response) {
      const account = user(res);
      res.json({ id: account.id, email: account.email, displayName: account.display_name });
    },
    async logout(_req: Request, res: Response) {
      await service.logout(res.locals.sessionId);
      res.status(204).end();
    },
  };
}
