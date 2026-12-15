import { Router } from 'express';
import type { Dependencies } from '../../common/dependencies.js';
import { AppError } from '../../common/errors.js';
import { createOpenApi } from '../../docs/openapi.js';
import { createSwaggerRouter } from '../../docs/swagger.js';

export function createPublicSystemRouter({ db, config }: Dependencies) {
  const router = Router();
  const openApi = createOpenApi(config);
  router.use(createSwaggerRouter());
  router.get('/health', (_req, res) => res.json({ status: 'ok' }));
  router.get('/ready', async (_req, res) => {
    try { await db.query('SELECT 1'); res.json({ status: 'ready', database: config.DATABASE_MODE }); }
    catch { res.status(503).json({ status: 'unavailable' }); }
  });
  router.get('/openapi.json', (_req, res) => res.json(openApi));
  router.get('/', (_req, res) => res.json({ name: 'RAG SaaS Backend', version: '0.1.0', docs: '/api-docs/', openapi: '/openapi.json', health: '/health' }));
  return router;
}

export function createProtectedSystemRouter({ config }: Dependencies) {
  const router = Router();
  router.get('/system/models', async (_req, res) => {
    try {
      const response = await fetch(`${config.OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error('Ollama unavailable');
      const data = await response.json() as { models?: { name: string }[] };
      const available = data.models?.map(m => m.name) ?? [];
      res.json({ chatModel: config.CHAT_MODEL, embeddingModel: config.EMBEDDING_MODEL, dimensions: config.EMBEDDING_DIMENSIONS, available });
    } catch { throw new AppError(503, 'OLLAMA_UNAVAILABLE', 'Start Ollama and download the configured models'); }
  });
  return router;
}
