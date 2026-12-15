import express from 'express';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import type { Dependencies } from './common/dependencies.js';
import { notFound } from './common/errors.js';
import { createErrorHandler } from './common/error-handler.js';
import { createRequestLogger } from './common/request-logger.js';
import { createRequireAuth } from './modules/auth/auth.middleware.js';
import { createPublicAuthRouter, createProtectedAuthRouter } from './modules/auth/auth.routes.js';
import { createPublicSystemRouter, createProtectedSystemRouter } from './modules/system/system.routes.js';
import { createOrganizationsRouter } from './modules/organizations/organizations.routes.js';
import { createCompaniesRouter } from './modules/companies/companies.routes.js';
import { createKnowledgeBasesRouter } from './modules/knowledge-bases/knowledge-bases.routes.js';
import { createDocumentsRouter } from './modules/documents/documents.routes.js';
import { createIngestionRouter } from './modules/ingestion/ingestion.routes.js';
import { createChatbotsRouter } from './modules/chatbots/chatbots.routes.js';
import { createChatRouter } from './modules/chat/chat.routes.js';

/** Compose HTTP middleware and feature routers; feature behavior lives in modules/. */
export function createApp(deps: Dependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(createRequestLogger(deps.logger));
  app.use(express.json({ limit: '32kb' }));
  app.use('/v1', rateLimit({ windowMs: 60000, limit: 120, standardHeaders: 'draft-8', legacyHeaders: false }));

  app.use(createPublicSystemRouter(deps));
  app.use('/v1', createPublicAuthRouter(deps));

  // Everything mounted after this middleware requires a valid session.
  app.use('/v1', createRequireAuth(deps.db));
  app.use('/v1', createProtectedAuthRouter(deps));
  app.use('/v1', createProtectedSystemRouter(deps));
  app.use('/v1', createOrganizationsRouter(deps));
  app.use('/v1', createCompaniesRouter(deps));
  app.use('/v1', createKnowledgeBasesRouter(deps));
  app.use('/v1', createDocumentsRouter(deps));
  app.use('/v1', createIngestionRouter(deps));
  app.use('/v1', createChatbotsRouter(deps));
  app.use('/v1', createChatRouter(deps));

  app.use((_req, _res, next) => next(notFound()));
  app.use(createErrorHandler(deps.logger));
  return app;
}
