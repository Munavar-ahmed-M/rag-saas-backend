import type { Config } from '../config/env.js';
import { schemas, ref, successSchemas, tags, tagFor } from './schemas.js';

// One source document powers Swagger UI, imports into Postman, and contract tests.
const json = (schema: object) => ({ 'application/json': { schema } });
const string = { type: 'string' };
const uuid = { type: 'string', format: 'uuid' };
const body = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  required: true, content: json({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false }),
});
const file = {
  required: true,
  content: { 'multipart/form-data': { schema: {
    type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' }, title: string },
  } } },
};
const paths: Record<string, Record<string, any>> = {};
function route(method: string, path: string, summary: string, requestBody?: object, status = 200, publicRoute = false) {
  const parameters = [...path.matchAll(/\{([^}]+)\}/g)].map(match => ({
    name: match[1], in: 'path', required: true, schema: uuid,
  }));
  (paths[path] ??= {})[method] = {
    summary, tags: [tagFor(path)],
    operationId: method + path.replace(/\{([^}]+)\}/g, 'by_$1').replace(/[^a-zA-Z0-9]+/g, '_'),
    security: publicRoute ? [] : [{ bearerAuth: [] }],
    ...(parameters.length ? { parameters } : {}), ...(requestBody ? { requestBody } : {}),
    responses: {
      [status]: { description: status === 202 ? 'Queued for processing' : status === 204 ? 'Success; no response body' : 'Success', ...(status === 204 ? {} : { content: json(successSchemas[`${method} ${path}`]) }) },
      '400': { description: 'Validation error', content: json(ref('Error')) }, '401': { description: 'Missing or expired session', content: json(ref('Error')) },
      '403': { description: 'Organization owner access required', content: json(ref('Error')) },
      '404': { description: 'Resource unavailable to this user', content: json(ref('Error')) }, '409': { description: 'Conflict or busy conversation', content: json(ref('Error')) },
      '500': { description: 'Unexpected error', content: json(ref('Error')) },
      '503': { description: 'Database or model unavailable', content: json(ref('Error')) },
      ...(path.startsWith('/v1') ? { '429': { description: 'Rate limit, daily quota, global service budget or concurrent-chat limit exceeded', content: { 'text/html': { schema: ref('RateLimitError') }, 'application/json':{schema:ref('Error')} } } } : {}),
    },
  };
}
route('post','/v1/auth/firebase','Exchange a recently authenticated, verified Firebase ID token for an opaque session',body({idToken:{...string,maxLength:12000}}),200,true);
route('get','/v1/me/limits','Current user daily usage and configured limits (UTC reset)');
route('get', '/health', 'Process liveness', undefined, 200, true);
route('get', '/ready', 'Database readiness (does not check model availability)', undefined, 200, true);
route('post', '/v1/auth/register', 'Register and receive an opaque Bearer session', body({ email: { ...string, format: 'email' }, password: { ...string, minLength: 10, maxLength: 128 }, displayName: string }), 201, true);
route('post', '/v1/auth/login', 'Log in', body({ email: string, password: string }), 200, true);
route('post', '/v1/auth/logout', 'Revoke the current session', undefined, 204);
route('get', '/v1/me', 'Current user');
route('get', '/v1/system/models', 'Configured and installed Ollama models');
route('get', '/v1/organizations', 'List organizations (up to 100)');
route('post', '/v1/organizations', 'Create an organization', body({ name: string }), 201);
route('get', '/v1/organizations/{orgId}/members', 'List members');
route('post', '/v1/organizations/{orgId}/members', 'Owner adds an already registered user', body({ email: string }), 201);
route('delete', '/v1/organizations/{orgId}/members/{userId}', 'Owner removes a member', undefined, 204);
route('get', '/v1/organizations/{orgId}/companies', 'List companies');
route('post', '/v1/organizations/{orgId}/companies', 'Create a company', body({ name: string, description: string }, ['name']), 201);
route('patch', '/v1/companies/{companyId}', 'Update or archive a company', body({ name: string, description: string, archived: { type: 'boolean' } }, []));
route('get', '/v1/companies/{companyId}/knowledge-bases', 'List knowledge bases');
route('post', '/v1/companies/{companyId}/knowledge-bases', 'Create a knowledge base', body({ name: string }), 201);
route('patch', '/v1/knowledge-bases/{kbId}', 'Rename a knowledge base', body({ name: string }));
route('get', '/v1/knowledge-bases/{kbId}/documents', 'List documents');
route('post', '/v1/knowledge-bases/{kbId}/documents', 'Upload PDF/TXT document', file, 202);
route('get', '/v1/documents/{documentId}', 'Document and version processing status');
route('delete', '/v1/documents/{documentId}', 'Exclude document immediately; clean up uploaded files', undefined, 204);
route('post', '/v1/documents/{documentId}/versions', 'Upload replacement without changing the active version until success', {
  required: true, content: { 'multipart/form-data': { schema: { type: 'object', required: ['file'], properties: { file: { type: 'string', format: 'binary' } } } } },
}, 202);
route('get', '/v1/ingestion-jobs/{jobId}', 'Read ingestion status');
route('post', '/v1/ingestion-jobs/{jobId}/retry', 'Retry a failed job', undefined, 202);
route('get', '/v1/companies/{companyId}/chatbots', 'List chatbots');
const kbSelection = {
  knowledgeBaseIds: { type: 'array', items: uuid, minItems: 1, maxItems: 20, uniqueItems: true, description: 'Select 1–20 knowledge bases, all from this company.' },
  knowledgeBaseId: { ...uuid, deprecated: true, description: 'Legacy single-selection alias. Do not send alongside knowledgeBaseIds.' },
};
const createBotBody = body({ name: string, ...kbSelection, instructions: string }, ['name']);
Object.assign(createBotBody.content['application/json'].schema, { oneOf: [
  { required: ['knowledgeBaseIds'], not: { required: ['knowledgeBaseId'] } },
  { required: ['knowledgeBaseId'], not: { required: ['knowledgeBaseIds'] } },
] });
route('post', '/v1/companies/{companyId}/chatbots', 'Create chatbot connected to one or more knowledge bases', createBotBody, 201);
route('patch', '/v1/chatbots/{chatbotId}', 'Update or archive active chatbot', body({ name: string, ...kbSelection, instructions: string, status: { type: 'string', enum: ['active', 'archived'] } }, []));
route('put', '/v1/chatbots/{chatbotId}/integration-key', 'Owner creates or rotates the server-side key. Copy it from this response.');
route('delete', '/v1/chatbots/{chatbotId}/integration-key', 'Owner revokes the server-side key', undefined, 204);
route('post', '/v1/integrations/chatbots/{chatbotId}/ask', 'Answer one question from this chatbot’s documents', body({ question: { ...string, minLength: 1, maxLength: 500, example: 'How much paid annual leave do full-time employees receive?' } }));
const integrationAsk = paths['/v1/integrations/chatbots/{chatbotId}/ask'].post;
integrationAsk.security = [{ chatbotApiKey: [] }];
integrationAsk.responses['401'].description = 'Missing, invalid, or revoked key for this chatbot';
integrationAsk.description = 'Call from a trusted server. Requests share the key issuer’s chat quotas. Each question is answered independently and saved in the chatbot’s conversation history.';
route('post', '/v1/chatbots/{chatbotId}/conversations', 'Create a conversation', undefined, 201);
route('get', '/v1/chatbots/{chatbotId}/conversations', 'List conversations');
route('get', '/v1/conversations/{conversationId}/messages', 'List first 100 messages with citation snapshots');
route('post', '/v1/conversations/{conversationId}/messages', 'Generate a grounded answer (non-streaming)', body({ content: { ...string, minLength: 1, maxLength: 500 } }), 201);
route('get', '/v1/organizations/{orgId}/usage', 'Aggregate successful answers, abstentions and latency');

const examples: Record<string, unknown> = {
  email: 'owner@example.test', password: 'Choose-a-long-passphrase!', displayName: 'Project Owner',
  name: 'Company A', description: 'Company employee policies', title: 'Leave policy',
  instructions: 'Keep answers concise and cite the policy.',
  content: 'How many annual leave days do full-time employees receive?',
};
for (const operations of Object.values(paths)) {
  for (const operation of Object.values(operations)) {
    const properties = operation.requestBody?.content?.['application/json']?.schema?.properties;
    if (!properties) continue;
    for (const [key, value] of Object.entries(properties)) {
      const property = value as Record<string, unknown>;
      if (key in examples) property.example = examples[key];
      if (['name', 'title', 'displayName'].includes(key)) { property.minLength = 1; property.maxLength = 160; }
      if (['instructions', 'description'].includes(key)) property.maxLength = 2000;
      if (key === 'email') { property.format = 'email'; property.maxLength = 254; }
      if (key === 'password') { property.minLength = 10; property.maxLength = 128; property.format = 'password'; }
      if (key === 'knowledgeBaseId') property.description = 'Copy the id returned when creating a knowledge base in this same company.';
    }
  }
}
paths['/ready'].get.responses['503'] = {
  description: 'Database is unavailable',
  content: json({ type: 'object', properties: { status: { type: 'string', enum: ['unavailable'] } } }),
};
paths['/v1/conversations/{conversationId}/messages'].post.description =
  'Non-streaming. Maximum 500 characters. Each question is answered independently; conversation history is saved but not sent as model context. A valid response can abstain when evidence is insufficient. Citations identify exact source versions.';
paths['/v1/conversations/{conversationId}/messages'].get.description =
  'Returns the first 100 messages. Historical source labels remain after document deletion; chunkId becomes null. Existing answer text is retained.';
paths['/v1/chatbots/{chatbotId}'].patch.description =
  'Updates an active chatbot. knowledgeBaseIds replaces the entire selection atomically; at least one is required when changing the selection. Removed bases stop contributing to new answers, including existing conversations. Archiving also makes its conversations inaccessible. This endpoint cannot restore an archived chatbot in the current MVP.';

export function createOpenApi(config: Pick<Config, 'MAX_UPLOAD_MB'>) {
  const configuredPaths = structuredClone(paths);
  for (const path of ['/v1/knowledge-bases/{kbId}/documents', '/v1/documents/{documentId}/versions']) {
    const upload = configuredPaths[path].post;
    upload.description = `Multipart upload: file is required. Maximum file size: ${config.MAX_UPLOAD_MB} MiB. Supports UTF-8 TXT and text-based PDF; no OCR. Returns HTTP 202 before processing. Poll the returned job.id until state is succeeded or failed. Replacements preserve the active version until processing succeeds.`;
    upload.responses['413'] = { description: 'Upload exceeds the configured file size limit', content: json(ref('Error')) };
    upload.responses['415'] = { description: 'Unsupported file type or invalid file contents', content: json(ref('Error')) };
    upload.responses['400'].description = 'Missing file, invalid multipart request, or invalid title';
    const properties = upload.requestBody.content['multipart/form-data'].schema.properties;
    properties.file.description = `Choose a PDF or TXT file, at most ${config.MAX_UPLOAD_MB} MiB.`;
    if (properties.title) { properties.title.minLength = 1; properties.title.maxLength = 160; properties.title.example = 'Leave policy'; }
  }
  return {
    openapi: '3.0.3',
    info: {
      title: 'RAG SaaS Backend', version: '0.1.0',
      description: `Local-first TypeScript/Express RAG API.\n\nGetting started: register or log in, copy the returned token, click Authorize, and paste only the token (without a Bearer prefix). Then create an organization, company, knowledge base, document and chatbot. Wait for document ingestion before sending questions.\n\nAll organization members can access all companies and conversations in that organization. Owner permissions are required to change membership. Session tokens are opaque and expire; they are not JWTs. List endpoints return at most 100 rows. Swagger authorization is kept in memory and is cleared when the page reloads.`,
    },
    servers: [{ url: '/' }], tags,
    components: {
      securitySchemes: { bearerAuth: {
        type: 'http', scheme: 'bearer',
        description: 'Paste the token returned by register/login. Swagger adds the Bearer prefix. Log out to revoke the current session.',
      }, chatbotApiKey: {
        type: 'http', scheme: 'bearer', description: 'Use a chatbot integration key beginning with gw_. Store it on your server.',
      } }, schemas,
    },
    paths: configuredPaths,
  };
}

// Default export for static tooling; HTTP responses use the actual app configuration.
export const openApi = createOpenApi({ MAX_UPLOAD_MB: 10 });
