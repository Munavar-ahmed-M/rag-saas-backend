import { digest } from '../modules/auth/auth.security.js';
import type { Config } from '../config/env.js';
import type { Database } from './database.js';

export async function migrate(db: Database, config: Config) {
  await db.transaction(async tx => {
    await tx.query('CREATE EXTENSION IF NOT EXISTS vector');
    await tx.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    // Lock makes concurrent server/worker startup safe on a server database.
    await tx.query('LOCK TABLE schema_migrations IN EXCLUSIVE MODE');
    const applied = await tx.query('SELECT version FROM schema_migrations WHERE version = 1');
    if (!applied.rows.length) {
      for (const statement of schema(config.EMBEDDING_DIMENSIONS).split('-- statement --')) {
        if (statement.trim()) await tx.query(statement);
      }
      await tx.query('INSERT INTO schema_migrations(version) VALUES (1)');
    }
    const multiKnowledge = await tx.query('SELECT version FROM schema_migrations WHERE version=2');
    if (!multiKnowledge.rows.length) {
      await tx.query('ALTER TABLE chatbots ADD CONSTRAINT chatbot_company_scope UNIQUE(id,organization_id,company_id)');
      await tx.query(`CREATE TABLE chatbot_knowledge_bases (
        chatbot_id uuid NOT NULL, organization_id uuid NOT NULL, company_id uuid NOT NULL,
        knowledge_base_id uuid NOT NULL, position integer NOT NULL CHECK(position>=0),
        PRIMARY KEY(chatbot_id,knowledge_base_id),
        FOREIGN KEY(chatbot_id,organization_id,company_id) REFERENCES chatbots(id,organization_id,company_id) ON DELETE CASCADE,
        FOREIGN KEY(knowledge_base_id,organization_id,company_id) REFERENCES knowledge_bases(id,organization_id,company_id)
      )`);
      await tx.query(`INSERT INTO chatbot_knowledge_bases(chatbot_id,organization_id,company_id,knowledge_base_id,position)
        SELECT id,organization_id,company_id,knowledge_base_id,0 FROM chatbots`);
      await tx.query('CREATE INDEX chatbot_knowledge_lookup ON chatbot_knowledge_bases(knowledge_base_id,organization_id)');
      await tx.query('INSERT INTO schema_migrations(version) VALUES (2)');
    }
    if (!(await tx.query('SELECT version FROM schema_migrations WHERE version=3')).rows.length) {
      await tx.query('ALTER TABLE users ADD COLUMN firebase_uid text UNIQUE');
      await tx.query('ALTER TABLE auth_sessions ADD COLUMN firebase_auth_time bigint');
      await tx.query(`CREATE TABLE api_usage_counters(counter_key text NOT NULL,period text NOT NULL,used integer NOT NULL CHECK(used>=0),PRIMARY KEY(counter_key,period))`);
      await tx.query(`CREATE TABLE api_chat_leases(user_id uuid PRIMARY KEY REFERENCES users(id),token uuid NOT NULL,expires_at timestamptz NOT NULL)`);
      await tx.query('INSERT INTO schema_migrations(version) VALUES(3)');
    }
    if (!(await tx.query('SELECT version FROM schema_migrations WHERE version=4')).rows.length) {
      await tx.query(`CREATE TABLE chatbot_api_keys (
        chatbot_id uuid PRIMARY KEY, organization_id uuid NOT NULL,
        issued_by uuid NOT NULL REFERENCES users(id), token_hash text NOT NULL UNIQUE,
        FOREIGN KEY(chatbot_id,organization_id) REFERENCES chatbots(id,organization_id) ON DELETE CASCADE
      )`);
      await tx.query('INSERT INTO schema_migrations(version) VALUES(4)');
    }
    const definition = {
      embeddingModel: config.EMBEDDING_MODEL, dimensions: config.EMBEDDING_DIMENSIONS,
      chunkSize: config.CHUNK_SIZE, chunkOverlap: config.CHUNK_OVERLAP, strategy: 'recursive-character-v1',
    };
    const fingerprint = digest(JSON.stringify(definition));
    const existing = await tx.query('SELECT fingerprint FROM rag_configurations WHERE id = 1');
    if (existing.rows.length && existing.rows[0].fingerprint !== fingerprint) {
      throw new Error('RAG configuration differs from this database. Restore the original embedding/chunk settings, or use a new DATA_DIR/database and re-ingest.');
    }
    await tx.query(`INSERT INTO rag_configurations(id, fingerprint, definition) VALUES (1,$1,$2::jsonb)
      ON CONFLICT (id) DO NOTHING`, [fingerprint, JSON.stringify(definition)]);
  });
}

function schema(dimensions: number) {
  return `
CREATE TABLE users (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL UNIQUE,
 password_hash text NOT NULL, display_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- statement --
CREATE TABLE auth_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash text NOT NULL UNIQUE, expires_at timestamptz NOT NULL, revoked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- statement --
CREATE TABLE organizations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- statement --
CREATE TABLE organization_members (
 organization_id uuid NOT NULL REFERENCES organizations(id), user_id uuid NOT NULL REFERENCES users(id),
 role text NOT NULL CHECK(role IN ('owner','member')), PRIMARY KEY(organization_id,user_id)
);
-- statement --
CREATE TABLE companies (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL REFERENCES organizations(id),
 name text NOT NULL, description text NOT NULL DEFAULT '', archived_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE knowledge_bases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL,
 company_id uuid NOT NULL, name text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(company_id,organization_id) REFERENCES companies(id,organization_id),
 UNIQUE(id,organization_id), UNIQUE(id,organization_id,company_id)
);
-- statement --
CREATE TABLE rag_configurations (
 id integer PRIMARY KEY, fingerprint text NOT NULL, definition jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
-- statement --
CREATE TABLE documents (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL,
 knowledge_base_id uuid NOT NULL, title text NOT NULL, active_version_id uuid, deleted_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(knowledge_base_id,organization_id) REFERENCES knowledge_bases(id,organization_id),
 UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE document_versions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, document_id uuid NOT NULL,
 version_number integer NOT NULL CHECK(version_number > 0), storage_key text NOT NULL,
 checksum text NOT NULL, mime_type text NOT NULL, size_bytes integer NOT NULL,
 status text NOT NULL DEFAULT 'queued' CHECK(status IN ('queued','processing','ready','failed','deleted')),
 rag_configuration_id integer NOT NULL REFERENCES rag_configurations(id),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(document_id,organization_id) REFERENCES documents(id,organization_id),
 UNIQUE(document_id,version_number), UNIQUE(id,organization_id), UNIQUE(id,organization_id,document_id)
);
-- statement --
ALTER TABLE documents ADD CONSTRAINT active_version_ownership
 FOREIGN KEY(active_version_id,organization_id,id) REFERENCES document_versions(id,organization_id,document_id);
-- statement --
CREATE TABLE ingestion_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL,
 document_version_id uuid NOT NULL UNIQUE, state text NOT NULL DEFAULT 'queued'
 CHECK(state IN ('queued','processing','succeeded','failed','cancelled')),
 stage text NOT NULL DEFAULT 'queued', attempts integer NOT NULL DEFAULT 0,
 max_attempts integer NOT NULL DEFAULT 3, available_at timestamptz NOT NULL DEFAULT now(),
 lease_expires_at timestamptz, lease_token uuid, error_code text,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(document_version_id,organization_id) REFERENCES document_versions(id,organization_id)
);
-- statement --
CREATE TABLE document_chunks (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL,
 document_version_id uuid NOT NULL, ordinal integer NOT NULL, content text NOT NULL,
 page integer, section text, search_vector tsvector GENERATED ALWAYS AS (to_tsvector('english',content)) STORED,
 FOREIGN KEY(document_version_id,organization_id) REFERENCES document_versions(id,organization_id),
 UNIQUE(document_version_id,ordinal), UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE chunk_embeddings (
 chunk_id uuid PRIMARY KEY, organization_id uuid NOT NULL,
 embedding vector(${dimensions}) NOT NULL,
 FOREIGN KEY(chunk_id,organization_id) REFERENCES document_chunks(id,organization_id) ON DELETE CASCADE
);
-- statement --
CREATE TABLE chatbots (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, company_id uuid NOT NULL,
 knowledge_base_id uuid NOT NULL, name text NOT NULL, instructions text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(company_id,organization_id) REFERENCES companies(id,organization_id),
 FOREIGN KEY(knowledge_base_id,organization_id,company_id) REFERENCES knowledge_bases(id,organization_id,company_id),
 UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, chatbot_id uuid NOT NULL,
 created_by uuid NOT NULL REFERENCES users(id), title text NOT NULL DEFAULT 'New conversation',
 busy_until timestamptz, busy_token uuid, created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(chatbot_id,organization_id) REFERENCES chatbots(id,organization_id), UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, conversation_id uuid NOT NULL,
 role text NOT NULL CHECK(role IN ('user','assistant')), content text NOT NULL,
 status text NOT NULL DEFAULT 'complete' CHECK(status IN ('complete','failed')),
 metadata jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(),
 FOREIGN KEY(conversation_id,organization_id) REFERENCES conversations(id,organization_id), UNIQUE(id,organization_id)
);
-- statement --
CREATE TABLE message_citations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid NOT NULL, message_id uuid NOT NULL,
 chunk_id uuid, ordinal integer NOT NULL, source jsonb NOT NULL,
 FOREIGN KEY(message_id,organization_id) REFERENCES messages(id,organization_id),
 FOREIGN KEY(chunk_id,organization_id) REFERENCES document_chunks(id,organization_id) ON DELETE SET NULL (chunk_id),
 UNIQUE(message_id,ordinal)
);
-- statement --
CREATE INDEX sessions_lookup ON auth_sessions(user_id,expires_at);
-- statement --
CREATE INDEX members_user ON organization_members(user_id);
-- statement --
CREATE INDEX companies_org ON companies(organization_id);
-- statement --
CREATE INDEX knowledge_bases_company ON knowledge_bases(company_id,organization_id);
-- statement --
CREATE INDEX documents_kb ON documents(knowledge_base_id,organization_id) WHERE deleted_at IS NULL;
-- statement --
CREATE INDEX jobs_claim ON ingestion_jobs(state,available_at,lease_expires_at);
-- statement --
CREATE INDEX chunks_version ON document_chunks(document_version_id,organization_id);
-- statement --
CREATE INDEX chunks_text ON document_chunks USING gin(search_vector);
-- statement --
CREATE INDEX embeddings_vector ON chunk_embeddings USING hnsw(embedding vector_cosine_ops);
-- statement --
CREATE INDEX chatbots_company ON chatbots(company_id,organization_id);
-- statement --
CREATE INDEX conversations_bot ON conversations(chatbot_id,organization_id);
-- statement --
CREATE INDEX messages_conversation ON messages(conversation_id,created_at,id);
-- statement --
CREATE INDEX citations_message ON message_citations(message_id,ordinal);
`;
}
