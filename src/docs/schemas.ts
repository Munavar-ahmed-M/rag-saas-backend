type Schema = Record<string, unknown>;
const text = (example?: string): Schema => ({ type: 'string', ...(example === undefined ? {} : { example }) });
const integer: Schema = { type: 'integer', minimum: 0 };
const timestamp: Schema = { type: 'string', format: 'date-time' };
const nullableTimestamp: Schema = { ...timestamp, nullable: true };
export const ref = (name: string): Schema => ({ $ref: `#/components/schemas/${name}` });
export const arrayOf = (items: Schema): Schema => ({ type: 'array', items });
const object = (properties: Record<string, Schema>, required: string[] = []): Schema => ({
  type: 'object', properties, ...(required.length ? { required } : {}),
});
const uuid: Schema = { type: 'string', format: 'uuid', example: '550e8400-e29b-41d4-a716-446655440000' };
const nullableUuid: Schema = { ...uuid, nullable: true };
const tenant = { id: uuid, organization_id: uuid, created_at: timestamp };
const metadata = object({
  model: text('qwen3.5:4b'), embeddingModel: text('all-minilm:22m'), ragConfigurationId: integer,
  latencyMs: integer, inputTokens: integer, outputTokens: integer, abstained: { type: 'boolean' }, retrievedChunks: integer,
});
const source = {
  documentId: uuid, documentVersionId: uuid, version: integer, title: text('Leave policy'), knowledgeBaseId: uuid, knowledgeBaseName: text('Employee policies'),
  page: { type: 'integer', nullable: true, minimum: 1 }, section: { type: 'string', nullable: true },
};

export const schemas: Record<string, Schema> = {
  Error: object({ error: object({
    code: text('VALIDATION_ERROR'), message: text('Request validation failed'),
    requestId: uuid,
    details: arrayOf(object({ path: arrayOf({ oneOf: [{ type: 'string' }, { type: 'integer' }] }), message: text() })),
  }, ['code', 'message', 'requestId']) }, ['error']),
  RateLimitError: { type: 'string', example: 'Too many requests, please try again later.' },
  User: object({ id: uuid, email: { type: 'string', format: 'email' }, display_name: text('Project Owner') }, ['id', 'email', 'display_name']),
  CurrentUser: object({ id: uuid, email: { type: 'string', format: 'email' }, displayName: text('Project Owner') }, ['id', 'email', 'displayName']),
  AuthSession: object({
    user: ref('User'), token: { type: 'string', description: 'Opaque session token. Paste this value into Authorize without a Bearer prefix.' },
    expiresAt: timestamp, tokenType: { type: 'string', enum: ['Bearer'] },
  }, ['user', 'token', 'expiresAt', 'tokenType']),
  Organization: object({ id: uuid, name: text('Demo Agency'), created_at: timestamp }, ['id', 'name', 'created_at']),
  OrganizationMembership: { allOf: [ref('Organization'), object({ role: { type: 'string', enum: ['owner', 'member'] } }, ['role'])] },
  Member: { allOf: [ref('User'), object({ role: { type: 'string', enum: ['owner', 'member'] } }, ['role'])] },
  AddedMember: object({ userId: uuid, role: { type: 'string', enum: ['member'] } }, ['userId', 'role']),
  Company: object({ ...tenant, name: text('Company A'), description: text('Employee policies'), archived_at: nullableTimestamp }, ['id', 'organization_id', 'name']),
  KnowledgeBase: object({ ...tenant, company_id: uuid, name: text('Employee policies') }, ['id', 'organization_id', 'company_id', 'name']),
  Document: object({ ...tenant, knowledge_base_id: uuid, title: text('Leave policy'), active_version_id: nullableUuid, deleted_at: nullableTimestamp,
    version_number: { type: 'integer', nullable: true }, active_status: { type: 'string', nullable: true },
    latest_version_id: nullableUuid, latest_status: { type: 'string', nullable: true },
    latest_version_number: { type: 'integer', nullable: true }, latest_size_bytes: { type: 'integer', nullable: true },
    latest_job_id: nullableUuid, latest_job_state: { type: 'string', nullable: true },
    latest_stage: { type: 'string', nullable: true }, latest_error_code: { type: 'string', nullable: true },
  }, ['id', 'organization_id', 'knowledge_base_id', 'title']),
  DocumentVersion: object({
    id: uuid, version_number: { type: 'integer', minimum: 1 }, status: { type: 'string', enum: ['queued', 'processing', 'ready', 'failed', 'deleted'] },
    mime_type: { type: 'string', enum: ['text/plain', 'application/pdf'] }, size_bytes: integer,
    created_at: timestamp, job_id: uuid, job_state: text(), stage: text(), error_code: { type: 'string', nullable: true },
  }, ['id', 'version_number', 'status']),
  DocumentDetail: { allOf: [ref('Document'), object({ versions: arrayOf(ref('DocumentVersion')) }, ['versions'])] },
  JobReference: object({ id: uuid, state: { type: 'string', enum: ['queued'] } }, ['id', 'state']),
  UploadAccepted: object({ document: ref('Document'), version: ref('DocumentVersion'), job: ref('JobReference') }, ['document', 'version', 'job']),
  IngestionJob: object({
    ...tenant, document_version_id: uuid,
    state: { type: 'string', enum: ['queued', 'processing', 'succeeded', 'failed', 'cancelled'] },
    stage: text('embedding'), attempts: integer, max_attempts: integer,
    error_code: { type: 'string', nullable: true }, updated_at: timestamp,
  }, ['id', 'state', 'stage', 'attempts', 'max_attempts']),
  Chatbot: object({ ...tenant, company_id: uuid, knowledge_base_ids: { type: 'array', items: uuid, minItems: 1, maxItems: 20, uniqueItems: true }, knowledge_base_id: { ...uuid, deprecated: true, description: 'First selected knowledge base; compatibility field only.' }, name: text('Policy Assistant'),
    instructions: text('Keep answers concise.'), status: { type: 'string', enum: ['active', 'archived'] },
  }, ['id', 'organization_id', 'company_id', 'knowledge_base_ids', 'name', 'status']),
  Conversation: object({ ...tenant, chatbot_id: uuid, created_by: uuid, title: text('New conversation') }, ['id', 'chatbot_id', 'title', 'created_at']),
  SourceInfo: object(source, ['documentId', 'documentVersionId', 'version', 'title']),
  Citation: object({ source: { type: 'integer', minimum: 1 }, chunkId: uuid, ...source }, ['source', 'chunkId', 'documentId', 'documentVersionId', 'version', 'title']),
  HistoricalCitation: object({ source: { type: 'integer', minimum: 1 }, chunkId: nullableUuid, sourceInfo: ref('SourceInfo') }, ['source', 'chunkId', 'sourceInfo']),
  Message: object({ ...tenant, conversation_id: uuid, role: { type: 'string', enum: ['user', 'assistant'] },
    content: text('Full-time employees receive 24 paid annual leave days per calendar year.'),
    status: { type: 'string', enum: ['complete', 'failed'] }, metadata,
  }, ['id', 'conversation_id', 'role', 'content', 'status', 'created_at']),
  HistoricalMessage: { allOf: [ref('Message'), object({ citations: arrayOf(ref('HistoricalCitation')) }, ['citations'])] },
  ChatTurn: object({ userMessage: ref('Message'), assistantMessage: { allOf: [ref('Message'), object({ citations: arrayOf(ref('Citation')) }, ['citations'])] } }, ['userMessage', 'assistantMessage']),
  Models: object({ chatModel: text('qwen3.5:4b'), embeddingModel: text('all-minilm:22m'), dimensions: { type: 'integer', example: 384 }, available: arrayOf(text()) }),
  Usage: object({
    responses: integer, abstentions: integer,
    total_latency_ms: { type: 'string', description: 'PostgreSQL numeric aggregate serialized as a decimal string.', example: '3803' },
    reported_input_tokens: { type: 'string', example: '367' }, reported_output_tokens: { type: 'string', example: '34' },
    tokenUsageMayBeUnavailable: { type: 'boolean', example: true },
  }),
};

export const tags = [
  ['System', 'Liveness, database readiness and local model availability.'],
  ['Authentication', 'Register or log in, then use the returned token in Authorize. Sessions are opaque Bearer tokens, not JWTs.'],
  ['Organizations', 'Organizations, owner-managed memberships and aggregate usage.'],
  ['Companies', 'Create, update, archive and restore companies.'],
  ['Knowledge bases', 'Create and rename document collections within a company.'],
  ['Documents', 'Upload English UTF-8 TXT or text-based PDF files and manage versions. OCR is not included.'],
  ['Ingestion', 'Poll asynchronous processing and retry failed jobs.'],
  ['Chatbots', 'Manage chatbots connected to 1–20 knowledge bases in the same company.'],
  ['Chat', 'Create conversations and generate non-streaming, cited answers. Questions are answered independently.'],
  ['Integrations', 'Create a chatbot-scoped key and ask questions from your server.'],
].map(([name, description]) => ({ name, description }));

export const successSchemas: Record<string, Schema> = {
  'get /health': object({ status: { type: 'string', enum: ['ok'] } }),
  'get /ready': object({ status: { type: 'string', enum: ['ready'] }, database: { type: 'string', enum: ['embedded', 'postgres'] } }),
  'post /v1/auth/firebase': ref('AuthSession'),
  'get /v1/me/limits': {type:'object',properties:{resetsAt:{type:'string',format:'date-time'},maxUploadMb:{type:'integer'},chat:{type:'object',properties:{used:{type:'integer'},limit:{type:'integer'}}},uploads:{type:'object',properties:{used:{type:'integer'},limit:{type:'integer'}}}}},
  'post /v1/auth/register': ref('AuthSession'), 'post /v1/auth/login': ref('AuthSession'), 'get /v1/me': ref('CurrentUser'),
  'get /v1/system/models': ref('Models'),
  'get /v1/organizations': arrayOf(ref('OrganizationMembership')), 'post /v1/organizations': ref('Organization'),
  'get /v1/organizations/{orgId}/members': arrayOf(ref('Member')), 'post /v1/organizations/{orgId}/members': ref('AddedMember'),
  'get /v1/organizations/{orgId}/companies': arrayOf(ref('Company')), 'post /v1/organizations/{orgId}/companies': ref('Company'),
  'patch /v1/companies/{companyId}': ref('Company'),
  'get /v1/companies/{companyId}/knowledge-bases': arrayOf(ref('KnowledgeBase')), 'post /v1/companies/{companyId}/knowledge-bases': ref('KnowledgeBase'),
  'patch /v1/knowledge-bases/{kbId}': ref('KnowledgeBase'),
  'get /v1/knowledge-bases/{kbId}/documents': arrayOf(ref('Document')), 'post /v1/knowledge-bases/{kbId}/documents': ref('UploadAccepted'),
  'get /v1/documents/{documentId}': ref('DocumentDetail'), 'post /v1/documents/{documentId}/versions': ref('UploadAccepted'),
  'get /v1/ingestion-jobs/{jobId}': ref('IngestionJob'), 'post /v1/ingestion-jobs/{jobId}/retry': ref('JobReference'),
  'get /v1/companies/{companyId}/chatbots': arrayOf(ref('Chatbot')), 'post /v1/companies/{companyId}/chatbots': ref('Chatbot'),
  'patch /v1/chatbots/{chatbotId}': ref('Chatbot'),
  'put /v1/chatbots/{chatbotId}/integration-key': object({ apiKey: { type: 'string' } }),
  'post /v1/integrations/chatbots/{chatbotId}/ask': object({
    answer: { type: 'string' }, abstained: { type: 'boolean' },
    citations: arrayOf(object({ title: { type: 'string' }, page: { type: 'integer', nullable: true },
      version: { type: 'integer' }, section: { type: 'string', nullable: true } })),
  }),
  'post /v1/chatbots/{chatbotId}/conversations': ref('Conversation'), 'get /v1/chatbots/{chatbotId}/conversations': arrayOf(ref('Conversation')),
  'get /v1/conversations/{conversationId}/messages': arrayOf(ref('HistoricalMessage')), 'post /v1/conversations/{conversationId}/messages': ref('ChatTurn'),
  'get /v1/organizations/{orgId}/usage': ref('Usage'),
};

export function tagFor(path: string) {
  if (path.includes('/integrations/') || path.endsWith('/integration-key')) return 'Integrations';
  if (path.includes('/auth/') || path === '/v1/me') return 'Authentication';
  if (path.includes('/ingestion-jobs/')) return 'Ingestion';
  if (path.includes('/documents')) return 'Documents';
  if (path.includes('/conversations')) return 'Chat';
  if (path.includes('/chatbots')) return 'Chatbots';
  if (path.includes('/knowledge-bases')) return 'Knowledge bases';
  if (path.includes('/companies')) return 'Companies';
  if (path.includes('/organizations')) return 'Organizations';
  return 'System';
}
