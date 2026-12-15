import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import 'dotenv/config';
const base = process.env.API_BASE_URL ?? `http://127.0.0.1:${process.env.PORT ?? 4310}`;
let token = '';
async function request(path: string, method = 'GET', data?: unknown) {
  const multipart = data instanceof FormData;
  const response = await fetch(`${base}${path}`, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(!multipart && data !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: multipart ? data : data === undefined ? undefined : JSON.stringify(data),
  });
  const text = await response.text();
  let result;
  try { result = JSON.parse(text); }
  catch { throw new Error(`Expected JSON from ${base}${path}; received HTTP ${response.status}. Check the API port and running application.`); }
  if (!response.ok) throw new Error(`${method} ${path}: ${JSON.stringify(result)}`);
  return result as Record<string, any>;
}
console.log('Creating an isolated demo organization and synthetic policy document.');
const account = await request('/v1/auth/register', 'POST', {
  email: `demo-${Date.now()}@example.test`, password: 'Local-demo-passphrase-123!', displayName: 'Demo Owner',
});
token = account.token;
const org = await request('/v1/organizations', 'POST', { name: 'Demo Agency' });
const company = await request(`/v1/organizations/${org.id}/companies`, 'POST', { name: 'Acme Demo' });
const kb = await request(`/v1/companies/${company.id}/knowledge-bases`, 'POST', { name: 'Employee policies' });
const file = await readFile(fileURLToPath(new URL('../examples/leave-policy.txt', import.meta.url)));
const form = new FormData();
form.set('file', new Blob([file], { type: 'text/plain' }), 'leave-policy.txt');
form.set('title', 'Acme Leave Policy');
const upload = await request(`/v1/knowledge-bases/${kb.id}/documents`, 'POST', form);
console.log('Document queued; waiting for the ingestion worker.');
const deadline = Date.now() + 10 * 60000;
while (true) {
  const job = await request(`/v1/ingestion-jobs/${upload.job.id}`);
  if (job.state === 'succeeded') break;
  if (job.state === 'failed' || job.state === 'cancelled') throw new Error(`Ingestion ${job.state}: ${job.error_code}. Check models, then retry the job.`);
  if (Date.now() > deadline) throw new Error('Demo timed out waiting for ingestion. Check that WORKER_ENABLED=true.');
  await new Promise(resolve => setTimeout(resolve, 1000));
}
const bot = await request(`/v1/companies/${company.id}/chatbots`, 'POST', { name: 'Policy Assistant', knowledgeBaseId: kb.id });
const cv = await request(`/v1/chatbots/${bot.id}/conversations`, 'POST');
const answer = await request(`/v1/conversations/${cv.id}/messages`, 'POST', { content: 'How many annual leave days do full-time employees receive?' });
console.log(JSON.stringify({ organizationId: org.id, companyId: company.id, knowledgeBaseId: kb.id, chatbotId: bot.id, conversationId: cv.id, answer: answer.assistantMessage }, null, 2));
console.log('Demo data remains in your local database. The account session token is deliberately not printed.');
