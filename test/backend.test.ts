import { beforeAll, beforeEach, afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { pino } from 'pino';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { readConfig, type Config } from '../src/config/env.js';
import { createDatabase, type Database } from '../src/database/database.js';
import { migrate } from '../src/database/migrations.js';
import { createApp } from '../src/app.js';
import { runNextJob, filePath, extractPages } from '../src/modules/documents/document.service.js';
import { AppError } from '../src/common/errors.js';
import { ABSTENTION, retrieve } from '../src/modules/chat/chat.service.js';
import { validateVectors, type ModelProvider } from '../src/modules/ai/model.provider.js';

let db: Database;
let config: Config;
let directory: string;
let app: ReturnType<typeof createApp>;
let failEmbedding = false;
let invalidCitation = false;
let onAnswer: (() => Promise<void>) | undefined;

// Deterministic local provider: tests exercise real SQL/vector operations and HTTP
// boundaries without downloading models. This does NOT measure real model quality.
const model: ModelProvider = {
  async embed(texts) {
    if (failEmbedding) throw new AppError(503, 'EMBEDDING_UNAVAILABLE', 'Test embedding outage');
    return texts.map(text => {
      const vector = Array<number>(384).fill(0);
      const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
      for (const word of words) {
        vector[createHash('sha256').update(word).digest().readUInt16BE(0) % 384] += 1;
      }
      if (!words.length) vector[0] = 1;
      return vector;
    });
  },
  async answer(system, question) {
    await onAnswer?.();
    if (question.includes('maternity')) return { answer: 'Unknown', citations: [] };
    const evidence = JSON.parse(system.split('Evidence, encoded as JSON: ')[1]);
    return { answer: evidence[0].text, citations: [invalidCitation ? 999 : 1], inputTokens: 100, outputTokens: 20 };
  },
};

beforeAll(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'rag-mvp-test-'));
  config = readConfig({ DATA_DIR: directory, LOG_LEVEL: 'silent', WORKER_ENABLED: 'false', USER_UPLOAD_PER_MINUTE: 100, MIN_SIMILARITY: 0.35 });
  db = await createDatabase(config, true);
  await migrate(db, config);
}, 60000);
beforeEach(() => {
  failEmbedding = false; invalidCitation = false; onAnswer = undefined;
  app = createApp({ db, config, model, logger: pino({ level: 'silent' }) });
});
afterAll(async () => {
  await db?.close();
  const resolved = path.resolve(directory);
  if (path.dirname(resolved) !== path.resolve(tmpdir()) || !path.basename(resolved).startsWith('rag-mvp-test-')) throw new Error('Unsafe cleanup path');
  await rm(resolved, { recursive: true, force: true });
});

async function account() {
  const email = `${randomUUID()}@example.test`;
  const response = await request(app).post('/v1/auth/register').send({ email, password: 'Test-password-123!', displayName: 'Test Owner' }).expect(201);
  return { token: response.body.token as string, userId: response.body.user.id as string, email };
}
const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
async function tenant() {
  const owner = await account();
  const org = (await request(app).post('/v1/organizations').set(auth(owner.token)).send({ name: 'Test org' }).expect(201)).body;
  const company = (await request(app).post(`/v1/organizations/${org.id}/companies`).set(auth(owner.token)).send({ name: 'Test company' }).expect(201)).body;
  const kb = (await request(app).post(`/v1/companies/${company.id}/knowledge-bases`).set(auth(owner.token)).send({ name: 'Policies' }).expect(201)).body;
  return { ...owner, org, company, kb };
}
async function upload(t: Awaited<ReturnType<typeof tenant>>, text = 'Full-time employees receive 24 paid annual leave days per calendar year.') {
  return (await request(app).post(`/v1/knowledge-bases/${t.kb.id}/documents`).set(auth(t.token))
    .field('title', 'Leave policy').attach('file', Buffer.from(text), 'policy.txt').expect(202)).body;
}
async function finish(jobId: string) {
  for (let n = 0; n < 30; n++) {
    const job = (await db.query('SELECT * FROM ingestion_jobs WHERE id=$1', [jobId])).rows[0];
    if (['succeeded', 'failed', 'cancelled'].includes(job.state)) return job;
    const ran = await runNextJob(db, config, model);
    if (!ran) return (await db.query('SELECT * FROM ingestion_jobs WHERE id=$1', [jobId])).rows[0];
  }
  throw new Error('Job did not settle');
}
async function conversation(t: Awaited<ReturnType<typeof tenant>>) {
  const bot = (await request(app).post(`/v1/companies/${t.company.id}/chatbots`).set(auth(t.token))
    .send({ name: 'Assistant', knowledgeBaseId: t.kb.id }).expect(201)).body;
  return (await request(app).post(`/v1/chatbots/${bot.id}/conversations`).set(auth(t.token)).expect(201)).body;
}

describe('database and configuration', () => {
  it('reapplies migrations safely and rejects incompatible embedding configurations', async () => {
    await migrate(db, config);
    await expect(migrate(db, { ...config, EMBEDDING_DIMENSIONS: 768 })).rejects.toThrow('RAG configuration differs');
  });
  it('rejects unsafe chunk settings and invalid vectors', () => {
    expect(() => readConfig({ CHUNK_SIZE: 100, CHUNK_OVERLAP: 100 })).toThrow();
    expect(() => validateVectors([[0, 0]], 1, 384)).toThrow();
    expect(() => validateVectors([Array(384).fill(0)], 1, 384)).toThrow();
    expect(() => filePath(config, '../outside.txt')).toThrow();
  });
  it('rolls back transactions', async () => {
    const name = randomUUID();
    await expect(db.transaction(async tx => { await tx.query('INSERT INTO organizations(name) VALUES($1)', [name]); throw new Error('rollback'); })).rejects.toThrow('rollback');
    expect((await db.query('SELECT id FROM organizations WHERE name=$1', [name])).rows).toHaveLength(0);
  });
});

describe('HTTP and authentication', () => {
  it('provides health, readiness and an API reference', async () => {
    await request(app).get('/health').expect(200);
    await request(app).get('/ready').expect(200);
    const result = await request(app).get('/openapi.json').expect(200);
    expect(result.body.openapi).toBe('3.0.3');
  });
  it('validates input without returning secrets and rejects unauthenticated requests', async () => {
    const bad = await request(app).post('/v1/auth/register').send({ email: 'bad', password: 'x', displayName: '' }).expect(400);
    expect(JSON.stringify(bad.body)).not.toContain('password_hash');
    await request(app).get('/v1/organizations').expect(401);
    await request(app).post('/v1/auth/login').send({ email: 'unknown@example.test', password: 'Test-password-123!' }).expect(401);
  });
  it('normalizes email, logs in and revokes sessions', async () => {
    const owner = await account();
    const login = await request(app).post('/v1/auth/login').send({ email: owner.email.toUpperCase(), password: 'Test-password-123!' }).expect(200);
    expect(login.body).not.toHaveProperty('password_hash');
    await request(app).get('/v1/me').set(auth(login.body.token)).expect(200);
    await request(app).post('/v1/auth/logout').set(auth(login.body.token)).expect(204);
    await request(app).get('/v1/me').set(auth(login.body.token)).expect(401);
  });
  it('rejects expired sessions', async () => {
    const owner = await account();
    await db.query(`UPDATE auth_sessions SET expires_at=now()-interval '1 minute' WHERE user_id=$1`, [owner.userId]);
    await request(app).get('/v1/me').set(auth(owner.token)).expect(401);
  });
});

describe('ownership', () => {
  it('returns cited answers to a scoped key and rejects cross-chatbot, rotated, and revoked keys', async () => {
    const owner = await tenant();
    const outsider = await tenant();
    const uploaded = await upload(owner, 'Full-time employees receive 18 paid annual leave days per calendar year.');
    expect((await finish(uploaded.job.id)).state).toBe('succeeded');
    const { chatbot_id: chatbotId } = await conversation(owner);
    const { chatbot_id: otherId } = await conversation(outsider);
    const keyPath = `/v1/chatbots/${chatbotId}/integration-key`;
    const askPath = `/v1/integrations/chatbots/${chatbotId}/ask`;
    const body = { question: 'How many paid annual leave days do full-time employees receive?' };

    await request(app).put(keyPath).set(auth(outsider.token)).expect(404);
    await db.query(`INSERT INTO organization_members(organization_id,user_id,role) VALUES($1,$2,'member')`,
      [owner.org.id, outsider.userId]);
    await request(app).put(keyPath).set(auth(outsider.token)).expect(403);
    await request(app).post(askPath).set(auth(owner.token)).send(body).expect(401);
    const issue = () => request(app).put(keyPath).set(auth(owner.token)).expect(200).expect('Cache-Control', 'no-store');
    const first = (await issue()).body.apiKey;
    const answer = await request(app).post(askPath).set(auth(first)).send(body).expect(200);
    expect(answer.body).toMatchObject({ answer: expect.stringContaining('18'), abstained: false,
      citations: [{ title: 'Leave policy', version: 1 }] });
    await request(app).post(`/v1/integrations/chatbots/${otherId}/ask`).set(auth(first)).send(body).expect(401);
    await request(app).get('/v1/organizations').set(auth(first)).expect(401);
    const rotated = (await issue()).body.apiKey;
    expect(rotated).not.toBe(first);
    await request(app).post(askPath).set(auth(first)).send(body).expect(401);
    await request(app).delete(keyPath).set(auth(owner.token)).expect(204);
    await request(app).post(askPath).set(auth(rotated)).send(body).expect(401);
  });

  it('blocks cross-organization company, document, ingestion and conversation access', async () => {
    const a = await tenant(); const b = await tenant();
    const doc = await upload(a); await finish(doc.job.id);
    const cv = await conversation(a);
    await request(app).get(`/v1/companies/${a.company.id}/knowledge-bases`).set(auth(b.token)).expect(404);
    await request(app).get(`/v1/documents/${doc.document.id}`).set(auth(b.token)).expect(404);
    await request(app).get(`/v1/ingestion-jobs/${doc.job.id}`).set(auth(b.token)).expect(404);
    await request(app).post(`/v1/ingestion-jobs/${doc.job.id}/retry`).set(auth(b.token)).expect(404);
    await request(app).delete(`/v1/documents/${doc.document.id}`).set(auth(b.token)).expect(404);
    await request(app).get(`/v1/conversations/${cv.id}/messages`).set(auth(b.token)).expect(404);
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(b.token)).send({ content: 'annual leave' }).expect(404);
    const sources = await retrieve(db, config, model, { orgId: b.org.id, kbId: a.kb.id, question: 'annual leave' });
    expect(sources).toHaveLength(0);
  });
  it('blocks cross-company knowledge-base assignments at both API and database boundaries', async () => {
    const t = await tenant();
    const co = (await request(app).post(`/v1/organizations/${t.org.id}/companies`).set(auth(t.token)).send({ name: 'Company B' }).expect(201)).body;
    await request(app).post(`/v1/companies/${co.id}/chatbots`).set(auth(t.token)).send({ name: 'Wrong company', knowledgeBaseId: t.kb.id }).expect(400);
    await expect(db.query(`INSERT INTO chatbots(organization_id,company_id,knowledge_base_id,name) VALUES($1,$2,$3,'Invalid')`, [t.org.id, co.id, t.kb.id])).rejects.toMatchObject({ code: '23503' });
  });
  it('restricts membership changes to the owner and revokes removed members access', async () => {
    const t = await tenant(); const member = await account();
    await request(app).post(`/v1/organizations/${t.org.id}/members`).set(auth(t.token)).send({ email: member.email }).expect(201);
    await request(app).get(`/v1/organizations/${t.org.id}/companies`).set(auth(member.token)).expect(200);
    await request(app).post(`/v1/organizations/${t.org.id}/members`).set(auth(member.token)).send({ email: t.email }).expect(403);
    await request(app).delete(`/v1/organizations/${t.org.id}/members/${member.userId}`).set(auth(t.token)).expect(204);
    await request(app).get(`/v1/organizations/${t.org.id}/companies`).set(auth(member.token)).expect(404);
  });
});

describe('document lifecycle and grounded chat', () => {
  it('extracts PDF page text and enforces the extracted text limit', async () => {
    const stream = 'BT /F1 12 Tf 72 720 Td (Employees receive 24 annual leave days.) Tj ET';
    const objects = [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    ];
    let pdf = '%PDF-1.4\n';
    const offsets = [0];
    objects.forEach((value, index) => { offsets.push(Buffer.byteLength(pdf)); pdf += `${index + 1} 0 obj\n${value}\nendobj\n`; });
    const xref = Buffer.byteLength(pdf);
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    const pages = await extractPages(Buffer.from(pdf), 'application/pdf', 10000);
    expect(pages[0].page).toBe(1);
    expect(pages[0].text).toContain('24 annual leave days');
    await expect(extractPages(Buffer.from('Too much text'), 'text/plain', 3)).rejects.toMatchObject({ code: 'DOCUMENT_TOO_LARGE' });
  });
  it('ingests a file, answers with citations, persists history and tracks usage', async () => {
    const t = await tenant(); const doc = await upload(t);
    expect((await finish(doc.job.id)).state).toBe('succeeded');
    const cv = await conversation(t);
    const response = await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token))
      .send({ content: 'How many annual leave days do employees receive?' }).expect(201);
    expect(response.body.assistantMessage.content).toContain('24');
    expect(response.body.assistantMessage.citations[0].documentVersionId).toBe(doc.version.id);
    const history = await request(app).get(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).expect(200);
    expect(history.body.map((m: any) => m.role)).toEqual(['user', 'assistant']);
    const usage = await request(app).get(`/v1/organizations/${t.org.id}/usage`).set(auth(t.token)).expect(200);
    expect(usage.body.responses).toBe(1);
    expect(Number(usage.body.reported_input_tokens)).toBe(100);
  });
  it('abstains when evidence is missing or model citations are invalid', async () => {
    const t = await tenant(); const cv = await conversation(t);
    let result = await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'What is the maternity leave allowance?' }).expect(201);
    expect(result.body.assistantMessage.content).toBe(ABSTENTION);
    const doc = await upload(t); await finish(doc.job.id);
    invalidCitation = true;
    result = await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave days' }).expect(201);
    expect(result.body.assistantMessage.content).toBe(ABSTENTION);
    expect(result.body.assistantMessage.citations).toHaveLength(0);
  });
  it('rejects unsupported and disguised binary uploads', async () => {
    const t = await tenant();
    await request(app).post(`/v1/knowledge-bases/${t.kb.id}/documents`).set(auth(t.token)).attach('file', Buffer.from('fake'), 'fake.pdf').expect(415);
    await request(app).post(`/v1/knowledge-bases/${t.kb.id}/documents`).set(auth(t.token)).attach('file', Buffer.from('fake'), 'fake.exe').expect(415);
    await request(app).post(`/v1/knowledge-bases/${t.kb.id}/documents`).set(auth(t.token)).attach('file', Buffer.from([0, 1]), 'fake.txt').expect(415);
  });
  it('keeps the active version on failure, then publishes a successful retry without duplicate chunks', async () => {
    const t = await tenant(); const doc = await upload(t); await finish(doc.job.id);
    const replacement = (await request(app).post(`/v1/documents/${doc.document.id}/versions`).set(auth(t.token))
      .attach('file', Buffer.from('Employees receive 30 annual leave days.'), 'replacement.txt').expect(202)).body;
    failEmbedding = true;
    await db.query('UPDATE ingestion_jobs SET attempts=2 WHERE id=$1', [replacement.job.id]);
    expect((await finish(replacement.job.id)).state).toBe('failed');
    let detail = (await request(app).get(`/v1/documents/${doc.document.id}`).set(auth(t.token)).expect(200)).body;
    expect(detail.active_version_id).toBe(doc.version.id);
    failEmbedding = false;
    await request(app).post(`/v1/ingestion-jobs/${replacement.job.id}/retry`).set(auth(t.token)).expect(202);
    expect((await finish(replacement.job.id)).state).toBe('succeeded');
    detail = (await request(app).get(`/v1/documents/${doc.document.id}`).set(auth(t.token)).expect(200)).body;
    expect(detail.active_version_id).toBe(replacement.version.id);
    const sources = await retrieve(db, config, model, { orgId: t.org.id, kbId: t.kb.id, question: 'annual leave' });
    expect(sources.every(s => s.document_version_id === replacement.version.id)).toBe(true);
    expect(await runNextJob(db, config, model)).toBe(false);
    const count = await db.query('SELECT count(*)::int AS count FROM document_chunks WHERE document_version_id=$1', [replacement.version.id]);
    expect(count.rows[0].count).toBe(1);
  });
  it('recovers an expired worker lease', async () => {
    const t = await tenant(); const doc = await upload(t);
    await db.query(`UPDATE ingestion_jobs SET state='processing',attempts=1,lease_token=$1,
      lease_expires_at=now()-interval '1 minute' WHERE id=$2`, [randomUUID(), doc.job.id]);
    const result = await finish(doc.job.id);
    expect(result.state).toBe('succeeded'); expect(result.attempts).toBe(2);
  });
  it('deletes indexed data and original files while preserving historical citation labels', async () => {
    const t = await tenant(); const doc = await upload(t); await finish(doc.job.id);
    const cv = await conversation(t);
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(201);
    const version = (await db.query('SELECT storage_key FROM document_versions WHERE id=$1', [doc.version.id])).rows[0];
    await request(app).delete(`/v1/documents/${doc.document.id}`).set(auth(t.token)).expect(204);
    expect((await db.query('SELECT id FROM document_chunks WHERE document_version_id=$1', [doc.version.id])).rows).toHaveLength(0);
    await expect(readFile(filePath(config, version.storage_key))).rejects.toMatchObject({ code: 'ENOENT' });
    const history = (await request(app).get(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).expect(200)).body;
    expect(history[1].citations[0].chunkId).toBeNull();
    expect(history[1].citations[0].sourceInfo.title).toBe('Leave policy');
    const result = await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(201);
    expect(result.body.assistantMessage.content).toBe(ABSTENTION);
  });
  it('does not persist an answer citing a document deleted during generation', async () => {
    const t = await tenant(); const doc = await upload(t); await finish(doc.job.id);
    const cv = await conversation(t);
    onAnswer = async () => { await request(app).delete(`/v1/documents/${doc.document.id}`).set(auth(t.token)).expect(204); };
    const result = await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(201);
    expect(result.body.assistantMessage.content).toBe(ABSTENTION);
  });
  it('rejects overlapping turns in a busy conversation', async () => {
    const t = await tenant(); const cv = await conversation(t);
    await db.query(`UPDATE conversations SET busy_until=now()+interval '1 minute',busy_token=$1 WHERE id=$2`, [randomUUID(), cv.id]);
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(409);
  });
  it('keeps the newest active version when older ingestion finishes later', async () => {
    const t = await tenant(); const doc = await upload(t); await finish(doc.job.id);
    const replace = async (text: string) => (await request(app).post(`/v1/documents/${doc.document.id}/versions`).set(auth(t.token))
      .attach('file', Buffer.from(text), 'replacement.txt').expect(202)).body;
    const older = await replace('Employees receive 30 annual leave days.');
    await db.query(`UPDATE ingestion_jobs SET available_at=now()+interval '1 hour' WHERE id=$1`, [older.job.id]);
    const newer = await replace('Employees receive 35 annual leave days.');
    expect((await finish(newer.job.id)).state).toBe('succeeded');
    await db.query('UPDATE ingestion_jobs SET available_at=now() WHERE id=$1', [older.job.id]);
    expect((await finish(older.job.id)).state).toBe('succeeded');
    const active = (await db.query('SELECT active_version_id FROM documents WHERE id=$1', [doc.document.id])).rows[0];
    expect(active.active_version_id).toBe(newer.version.id);
  });
  it('cancels queued ingestion when a document is deleted', async () => {
    const t = await tenant(); const doc = await upload(t);
    await request(app).delete(`/v1/documents/${doc.document.id}`).set(auth(t.token)).expect(204);
    const job = (await db.query('SELECT state FROM ingestion_jobs WHERE id=$1', [doc.job.id])).rows[0];
    expect(job.state).toBe('cancelled');
    expect(await runNextJob(db, config, model)).toBe(false);
    await request(app).post(`/v1/ingestion-jobs/${doc.job.id}/retry`).set(auth(t.token)).expect(404);
  });
  it('releases the conversation lease after model failure without saving a partial turn', async () => {
    const t = await tenant(); const doc = await upload(t); await finish(doc.job.id);
    const cv = await conversation(t);
    failEmbedding = true;
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(503);
    expect((await db.query('SELECT id FROM messages WHERE conversation_id=$1', [cv.id])).rows).toHaveLength(0);
    failEmbedding = false;
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(201);
  });
});

describe('multiple knowledge bases per chatbot', () => {
  async function addBase(t: Awaited<ReturnType<typeof tenant>>, name: string) {
    return (await request(app).post(`/v1/companies/${t.company.id}/knowledge-bases`).set(auth(t.token)).send({ name }).expect(201)).body;
  }
  it('creates ordered links, preserves them on unrelated edits, and replaces them atomically', async () => {
    const t = await tenant(); const second = await addBase(t, 'Travel');
    const url = `/v1/companies/${t.company.id}/chatbots`;
    const bot = (await request(app).post(url).set(auth(t.token)).send({ name: 'Combined', knowledgeBaseIds: [second.id, t.kb.id] }).expect(201)).body;
    expect(bot.knowledge_base_ids).toEqual([second.id, t.kb.id]);
    expect(bot.knowledge_base_id).toBe(second.id);
    const edited = await request(app).patch(`/v1/chatbots/${bot.id}`).set(auth(t.token)).send({ name: 'Renamed' }).expect(200);
    expect(edited.body.knowledge_base_ids).toEqual([second.id, t.kb.id]);
    const replaced = await request(app).patch(`/v1/chatbots/${bot.id}`).set(auth(t.token)).send({ knowledgeBaseIds: [t.kb.id] }).expect(200);
    expect(replaced.body.knowledge_base_ids).toEqual([t.kb.id]);
    expect((await request(app).get(url).set(auth(t.token)).expect(200)).body[0].knowledge_base_ids).toEqual([t.kb.id]);
    const legacy = (await request(app).post(url).set(auth(t.token)).send({ name: 'Legacy', knowledgeBaseId: second.id }).expect(201)).body;
    expect(legacy.knowledge_base_ids).toEqual([second.id]);
  });
  it('rejects empty, duplicate, excessive and ambiguous selections on create and edit', async () => {
    const t = await tenant(); const cv = await conversation(t);
    const invalid = [{ knowledgeBaseIds: [] }, { knowledgeBaseIds: [t.kb.id, t.kb.id] }, { knowledgeBaseIds: [t.kb.id, t.kb.id.toUpperCase()] }, { knowledgeBaseIds: ['bad'] },
      { knowledgeBaseIds: Array.from({ length: 21 }, () => randomUUID()) }, { knowledgeBaseIds: [t.kb.id], knowledgeBaseId: t.kb.id }];
    for (const selection of invalid) {
      await request(app).post(`/v1/companies/${t.company.id}/chatbots`).set(auth(t.token)).send({ name: 'Invalid', ...selection }).expect(400);
      await request(app).patch(`/v1/chatbots/${cv.chatbot_id}`).set(auth(t.token)).send(selection).expect(400);
    }
  });
  it('blocks cross-company and cross-tenant links and rolls back invalid changes', async () => {
    const t = await tenant(); const foreign = await tenant(); const cv = await conversation(t);
    const otherCompany = (await request(app).post(`/v1/organizations/${t.org.id}/companies`).set(auth(t.token)).send({ name: 'Other' }).expect(201)).body;
    const otherBase = (await request(app).post(`/v1/companies/${otherCompany.id}/knowledge-bases`).set(auth(t.token)).send({ name: 'Private' }).expect(201)).body;
    for (const [base, status] of [[otherBase, 400], [foreign.kb, 404]] as const) {
      await request(app).post(`/v1/companies/${t.company.id}/chatbots`).set(auth(t.token)).send({ name: 'Invalid', knowledgeBaseIds: [t.kb.id, base.id] }).expect(status);
      await request(app).patch(`/v1/chatbots/${cv.chatbot_id}`).set(auth(t.token)).send({ name: 'Should roll back', knowledgeBaseIds: [base.id] }).expect(status);
    }
    const listed = (await request(app).get(`/v1/companies/${t.company.id}/chatbots`).set(auth(t.token)).expect(200)).body;
    expect(listed[0].name).toBe('Assistant'); expect(listed[0].knowledge_base_ids).toEqual([t.kb.id]);
    await expect(db.query(`INSERT INTO chatbot_knowledge_bases(chatbot_id,organization_id,company_id,knowledge_base_id,position) VALUES($1,$2,$3,$4,1)`,
      [cv.chatbot_id, t.org.id, t.company.id, otherBase.id])).rejects.toThrow();
  });
  it('retrieves both linked bases, excludes unlinked knowledge and applies edits to existing conversations', async () => {
    const t = await tenant(); const second = await addBase(t, 'Travel'); const third = await addBase(t, 'Unlinked');
    for (const [base, text] of [[t.kb, 'Annual leave policy: employees receive 24 annual leave days.'], [second, 'Travel reimbursement policy: travel reimbursement is 75 dollars.'], [third, 'Unlinked travel reimbursement annual leave secret is 999 dollars.']] as const) {
      const doc = await upload({ ...t, kb: base }, text); expect((await finish(doc.job.id)).state).toBe('succeeded');
    }
    const bot = (await request(app).post(`/v1/companies/${t.company.id}/chatbots`).set(auth(t.token)).send({ name: 'Combined', knowledgeBaseIds: [t.kb.id, second.id] }).expect(201)).body;
    const cv = (await request(app).post(`/v1/chatbots/${bot.id}/conversations`).set(auth(t.token)).expect(201)).body;
    const matches = await retrieve(db, config, model, { orgId: t.org.id, companyId: t.company.id, chatbotId: bot.id, kbIds: [t.kb.id, second.id, third.id], question: 'annual leave travel reimbursement policy' });
    expect(new Set(matches.map(row => row.knowledge_base_id))).toEqual(new Set([t.kb.id, second.id]));
    for (const [question, id] of [['annual leave days', t.kb.id], ['travel reimbursement dollars', second.id]]) {
      const turn = (await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: question }).expect(201)).body;
      expect(turn.assistantMessage.citations[0].knowledgeBaseId).toBe(id);
    }
    await request(app).patch(`/v1/chatbots/${bot.id}`).set(auth(t.token)).send({ knowledgeBaseIds: [t.kb.id] }).expect(200);
    const turn = (await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'travel reimbursement dollars' }).expect(201)).body;
    expect(turn.assistantMessage.citations.every((c: any) => c.knowledgeBaseId === t.kb.id)).toBe(true);
    expect(turn.assistantMessage.content).not.toContain('75');
    const history = (await request(app).get(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).expect(200)).body;
    expect(history.some((m: any) => m.citations.some((c: any) => c.sourceInfo?.knowledgeBaseId === second.id))).toBe(true);
  });
  it('discards an in-flight answer if its knowledge base is disconnected', async () => {
    const t = await tenant(); const second = await addBase(t, 'Empty');
    const doc = await upload(t); await finish(doc.job.id); const cv = await conversation(t);
    onAnswer = async () => { await request(app).patch(`/v1/chatbots/${cv.chatbot_id}`).set(auth(t.token)).send({ knowledgeBaseIds: [second.id] }).expect(200); };
    const turn = (await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({ content: 'annual leave' }).expect(201)).body;
    expect(turn.assistantMessage.content).toBe(ABSTENTION); expect(turn.assistantMessage.citations).toEqual([]);
  });
  it('backfills existing assignments and reruns migration without duplicating links', async () => {
    const isolated = await createDatabase(config, true);
    try {
      await migrate(isolated, config);
      await isolated.query('DROP TABLE chatbot_knowledge_bases');
      await isolated.query('ALTER TABLE chatbots DROP CONSTRAINT chatbot_company_scope');
      await isolated.query('DELETE FROM schema_migrations WHERE version=2');
      const org = (await isolated.query("INSERT INTO organizations(name) VALUES('Legacy') RETURNING id")).rows[0];
      const co = (await isolated.query("INSERT INTO companies(organization_id,name) VALUES($1,'Legacy') RETURNING id", [org.id])).rows[0];
      const kb = (await isolated.query("INSERT INTO knowledge_bases(organization_id,company_id,name) VALUES($1,$2,'Legacy') RETURNING id", [org.id, co.id])).rows[0];
      const bot = (await isolated.query("INSERT INTO chatbots(organization_id,company_id,knowledge_base_id,name) VALUES($1,$2,$3,'Legacy') RETURNING id", [org.id, co.id, kb.id])).rows[0];
      await migrate(isolated, config); await migrate(isolated, config);
      const links = (await isolated.query('SELECT * FROM chatbot_knowledge_bases WHERE chatbot_id=$1', [bot.id])).rows;
      expect(links).toHaveLength(1); expect(links[0].knowledge_base_id).toBe(kb.id);
    } finally { await isolated.close(); }
  }, 60000);
});


describe('durable API budgets', () => {
  it('counts attempts, rejects daily overages across new app instances and leaves other users independent', async () => {
    const t=await tenant();const other=await tenant();const cv=await conversation(t);
    const limited={...config,USER_CHAT_DAILY_LIMIT:1,GLOBAL_CHAT_DAILY_LIMIT:100000};
    app=createApp({db,config:limited,model,logger:pino({level:'silent'})});
    await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({content:'unknown'}).expect(201);
    app=createApp({db,config:limited,model,logger:pino({level:'silent'})});
    const denied=await request(app).post(`/v1/conversations/${cv.id}/messages`).set(auth(t.token)).send({content:'unknown'}).expect(429);
    expect(denied.body.error.code).toBe('USAGE_LIMIT_EXCEEDED');
    const summary=(await request(app).get('/v1/me/limits').set(auth(t.token)).expect(200)).body;
    expect(summary.chat).toEqual({used:1,limit:1});
    expect((await request(app).get('/v1/me/limits').set(auth(other.token)).expect(200)).body.chat.used).toBe(0);
  });
  it('reserves upload quotas atomically and rolls back rejected global charges', async () => {
    const {reserveUsage}=await import('../src/modules/usage/usage.service.js');const t=await tenant();
    const limited={...config,USER_UPLOAD_DAILY_LIMIT:2,USER_UPLOAD_PER_MINUTE:100,GLOBAL_UPLOAD_DAILY_LIMIT:100000};
    const before=(await db.query("SELECT COALESCE(sum(used),0) AS n FROM api_usage_counters WHERE counter_key='global:upload'")).rows[0].n;
    const results=await Promise.allSettled(Array.from({length:5},()=>reserveUsage(db,limited,t.userId,'upload')));
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(2);
    const after=(await db.query("SELECT COALESCE(sum(used),0) AS n FROM api_usage_counters WHERE counter_key='global:upload'")).rows[0].n;
    expect(Number(after)-Number(before)).toBe(2);
  });
  it('allows one chat per user across conversations and releases its lease', async()=>{
    const {reserveUsage}=await import('../src/modules/usage/usage.service.js');const t=await tenant();
    const release=await reserveUsage(db,config,t.userId,'chat');
    await expect(reserveUsage(db,config,t.userId,'chat')).rejects.toMatchObject({code:'USER_CHAT_BUSY'});
    await release();const again=await reserveUsage(db,config,t.userId,'chat');await again();
  });
  it('rejects global budget overflow without calling the model, and minute budgets separately',async()=>{
    const {takeCounter,reserveUsage}=await import('../src/modules/usage/usage.service.js');const key=`budget:${randomUUID()}`;
    await takeCounter(db,key,'day',3,2);
    await expect(takeCounter(db,key,'day',3,2)).rejects.toMatchObject({status:429});
    expect((await db.query('SELECT used FROM api_usage_counters WHERE counter_key=$1',[key])).rows[0].used).toBe(2);
    const t=await tenant();const c={...config,USER_UPLOAD_PER_MINUTE:1,GLOBAL_UPLOAD_DAILY_LIMIT:100000};
    await reserveUsage(db,c,t.userId,'upload');await expect(reserveUsage(db,c,t.userId,'upload')).rejects.toMatchObject({status:429});
  });
  it('caps ingestion chunks before embedding calls',async()=>{
    const t=await tenant();const doc=await upload(t,'Annual policy. '.repeat(300));
    await runNextJob(db,{...config,MAX_EMBEDDING_CHUNKS_PER_DOCUMENT:1},model);
    const job=(await db.query('SELECT state,error_code FROM ingestion_jobs WHERE id=$1',[doc.job.id])).rows[0];
    expect(job.state).toBe('failed');expect(job.error_code).toBe('DOCUMENT_CHUNK_LIMIT');
  });
});

describe('Firebase identity boundary',()=>{
  function enableFirebase(email=`${randomUUID()}@example.test`,uid=randomUUID()) {
    const identity={uid,email,email_verified:true,name:'Firebase Owner',auth_time:Math.floor(Date.now()/1000)};
    const account={disabled:false,emailVerified:true,tokensValidAfterTime:'1970-01-01T00:00:00Z'};
    const firebase={async verifyIdToken(token:string){if(token!=='valid-token')throw Error('Invalid token');return identity;},async getUser(){return account;}};
    app=createApp({db,config:{...config,AUTH_PROVIDER:'firebase'},model,firebase,logger:pino({level:'silent'})});
    return {identity,account};
  }
  it('rejects forged tokens, unverified emails, stale sign-ins and legacy login bypass',async()=>{
    const {identity}=enableFirebase();
    await request(app).post('/v1/auth/firebase').send({idToken:'forged'}).expect(401);
    identity.email_verified=false;await request(app).post('/v1/auth/firebase').send({idToken:'valid-token'}).expect(403);
    identity.email_verified=true;identity.auth_time-=600;await request(app).post('/v1/auth/firebase').send({idToken:'valid-token'}).expect(401);
    await request(app).post('/v1/auth/login').send({email:identity.email,password:'Test-password-123!'}).expect(403);
    await request(app).post('/v1/auth/register').send({email:identity.email,password:'Test-password-123!',displayName:'Bypass'}).expect(403);
  });
  it('issues revocable opaque sessions for verified UIDs and rejects disabled/revoked users',async()=>{
    const {identity,account}=enableFirebase();
    const login=(await request(app).post('/v1/auth/firebase').send({idToken:'valid-token'}).expect(200)).body;
    expect(login.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await request(app).get('/v1/me').set(auth(login.token)).expect(200);
    const second=(await request(app).post('/v1/auth/firebase').send({idToken:'valid-token'}).expect(200)).body;
    expect(second.user.id).toBe(login.user.id);
    account.disabled=true;await request(app).get('/v1/me').set(auth(login.token)).expect(401);
    account.disabled=false;account.emailVerified=false;await request(app).get('/v1/me').set(auth(login.token)).expect(401);
    account.emailVerified=true;account.tokensValidAfterTime=new Date((identity.auth_time+1)*1000).toISOString();
    await request(app).get('/v1/me').set(auth(login.token)).expect(401);
    account.tokensValidAfterTime='1970-01-01T00:00:00Z';
    await request(app).post('/v1/auth/logout').set(auth(second.token)).expect(204);
    await request(app).get('/v1/me').set(auth(second.token)).expect(401);
  });
  it('does not auto-link existing local users by matching email or accept their old sessions',async()=>{
    const t=await tenant();enableFirebase(t.email);
    await request(app).post('/v1/auth/firebase').send({idToken:'valid-token'}).expect(409);
    await request(app).get('/v1/me').set(auth(t.token)).expect(401);
    expect((await db.query('SELECT firebase_uid FROM users WHERE id=$1',[t.userId])).rows[0].firebase_uid).toBeNull();
  });
});

