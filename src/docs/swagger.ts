import { Router } from 'express';
import helmet from 'helmet';
import swaggerUi from 'swagger-ui-express';

/** Swagger UI assets are served locally; the document uses the current origin. */
export function createSwaggerRouter() {
  const router = Router();
  router.get('/docs', (_req, res) => res.redirect('/api-docs/'));
  router.use('/api-docs',
    // Preserve Helmet's defaults, but don't upgrade local HTTP asset/API requests to HTTPS.
    helmet.contentSecurityPolicy({ directives: { upgradeInsecureRequests: null } }),
    swaggerUi.serve,
    swaggerUi.setup(undefined, {
      customSiteTitle: 'RAG Backend — Swagger UI',
      swaggerOptions: {
        url: '/openapi.json', validatorUrl: null, persistAuthorization: false,
        displayRequestDuration: true, filter: true, docExpansion: 'none',
      },
    }),
  );
  return router;
}
