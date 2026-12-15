import { describe, expect, it } from 'vitest';
import SwaggerParser from '@apidevtools/swagger-parser';
import request from 'supertest';
import { pino } from 'pino';
import { createApp } from '../src/app.js';
import { readConfig } from '../src/config/env.js';
import type { Database } from '../src/database/database.js';
import type { ModelProvider } from '../src/modules/ai/model.provider.js';
import { createOpenApi } from '../src/docs/openapi.js';

const config = readConfig({ PORT: 4917, MAX_UPLOAD_MB: 3 });
const db = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as Database;
const app = createApp({ db, config, model: {} as ModelProvider, logger: pino({ level: 'silent' }) });

describe('Swagger documentation', () => {
  it('publishes a valid OpenAPI document with response schemas for every API operation', async () => {
    const document = createOpenApi(config);
    await SwaggerParser.validate(JSON.parse(JSON.stringify(document)));
    const ids = new Set<string>();
    for (const operations of Object.values(document.paths)) {
      for (const operation of Object.values(operations)) {
        expect(operation.tags).toHaveLength(1);
        expect(ids.has(operation.operationId)).toBe(false);
        ids.add(operation.operationId);
        const success = Object.entries(operation.responses).find(([code]) => /^2/.test(code));
        expect(success).toBeDefined();
        if (success![0] !== '204') expect((success![1] as any).content['application/json'].schema).toBeDefined();
        else expect(success![1]).not.toHaveProperty('content');
      }
    }
  });
  it('serves the UI and assets without authentication under a compatible local CSP', async () => {
    await request(app).get('/docs').expect(302).expect('Location', '/api-docs/');
    const response = await request(app).get('/api-docs/').expect(200);
    expect(response.text).toContain('RAG Backend — Swagger UI');
    expect(response.headers['content-security-policy']).not.toContain('upgrade-insecure-requests');
    expect(response.headers['content-security-policy']).not.toContain("script-src 'self' 'unsafe-inline'");
    await request(app).get('/api-docs/swagger-ui.css').expect(200);
    const script = await request(app).get('/api-docs/swagger-ui-init.js').expect(200);
    expect(script.text).toContain('/openapi.json');
    expect(script.text).toContain('"persistAuthorization": false');
  });
  it('uses the current origin and documents the actual configured upload limit', async () => {
    const response = await request(app).get('/openapi.json').expect(200);
    expect(response.body.servers).toEqual([{ url: '/' }]);
    const upload = response.body.paths['/v1/knowledge-bases/{kbId}/documents'].post;
    expect(upload.description).toContain('3 MiB');
    expect(upload.requestBody.content['multipart/form-data'].schema.required).toEqual(['file']);
  });
  it('keeps protected operations behind Bearer authentication', async () => {
    const document = createOpenApi(config);
    expect(document.paths['/v1/auth/login'].post.security).toEqual([]);
    expect(document.paths['/v1/organizations'].get.security).toEqual([{ bearerAuth: [] }]);
    await request(app).get('/v1/organizations').expect(401);
    await request(app).get('/v1/organizations').set('Authorization', `Bearer ${'x'.repeat(43)}`).expect(401);
  });
});
