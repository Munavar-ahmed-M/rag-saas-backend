# Database design

The schema is implemented in `src/database/migrations.ts`. UUID primary keys identify tenant resources. PostgreSQL `timestamptz` stores timestamps; `jsonb` stores configuration and source snapshots. Version 1 uses a fixed-dimension pgvector column matching the configured embedding model.

```mermaid
erDiagram
  users ||--o{ auth_sessions : authenticates
  users ||--o{ organization_members : joins
  organizations ||--o{ organization_members : contains
  organizations ||--o{ companies : owns
  companies ||--o{ knowledge_bases : contains
  companies ||--o{ chatbots : contains
  knowledge_bases ||--o{ documents : contains
  knowledge_bases ||--o{ chatbot_knowledge_bases : supplies
  chatbots ||--|{ chatbot_knowledge_bases : selects
  documents ||--o{ document_versions : versions
  document_versions ||--|| ingestion_jobs : processes
  document_versions ||--o{ document_chunks : splits
  document_chunks ||--|| chunk_embeddings : embeds
  chatbots ||--o{ conversations : hosts
  conversations ||--o{ messages : records
  messages ||--o{ message_citations : supports
  document_chunks o|--o{ message_citations : references
```

## Tables

| Table | Ownership / constraints |
| --- | --- |
| `users` | Unique normalized email; password hash; display name |
| `auth_sessions` | User FK; unique SHA-256 token hash; expiry and revocation |
| `organizations` | Organization root and creation time |
| `organization_members` | Composite organization/user PK; role owner/member |
| `companies` | Organization FK; composite `(id,organization_id)` uniqueness; archive timestamp |
| `knowledge_bases` | Composite FK to company; unique `(id,organization_id,company_id)` |
| `rag_configurations` | Versioned immutable ingestion definition and fingerprint; one supported configuration in this release |
| `documents` | Composite FK to knowledge base; active version pointer; soft-deletion timestamp |
| `document_versions` | Composite FK to document; unique document/version number; file checksum; processing state; ingestion configuration |
| `ingestion_jobs` | One job per document version; attempts, stage, availability, lease token, expiry, safe error code |
| `document_chunks` | Composite FK to version; unique version/ordinal; page metadata; generated English search vector |
| `chunk_embeddings` | Composite FK to chunk; one vector per chunk; cascades on chunk deletion |
| `chatbots` | Composite FKs enforce company and knowledge base ownership; instructions; active/archive status |
| `chatbot_knowledge_bases` | Composite chatbot/base PK; same-company and organization composite FKs; ordered position; canonical retrieval scope |
| `conversations` | Composite chatbot FK; creator; title; short-lived turn lock |
| `messages` | Composite conversation FK; role/content; model and usage metadata |
| `message_citations` | Composite message/chunk FKs; source snapshots survive chunk deletion; citation ordinal |
| `schema_migrations` | Transactional migration version ledger |

The active-version FK references `(version_id,organization_id,document_id)`, preventing selection of another document's version. Citation deletion nulls only `chunk_id`, preserving organization ownership and historical source labels.

## Index strategy

Membership, organization/company ownership, document collection, job claim, chunk version, conversation, and citation lookups are indexed. Chunk text has a GIN index; embeddings have an HNSW cosine index. The current retrieval query intentionally materializes authorized chunks and ranks them exactly. The HNSW index is available for a future measured retrieval redesign rather than being claimed as an active optimization.

## State and transactions

- Upload: write a generated file, then create document version and job together. Database errors trigger file cleanup. A hard process crash between filesystem write and DB commit can leave an orphan; reconciliation is future work.
- Ingestion: claim under row lock, extract/embed outside the transaction, then atomically publish all indexed data and the active pointer. A worker token prevents stale owners from publishing.
- Replacement: lock the document before publishing; only newer ready versions can become active.
- Deletion: lock/update document, cancel jobs, delete indexed chunks/vectors, then mark versions deleted. Retry physical file cleanup separately.
- Chat: acquire per-conversation lease, retrieve/generate outside transaction, then lock source documents and persist both messages plus citations together. Incomplete or model-failed turns are not stored as successful history.

## Migration policy

Startup applies numbered migrations under a schema-ledger lock. Changes to embedding model, dimensions, or chunk settings cause a fingerprint mismatch and stop startup. This is deliberate: restoring the original settings or creating a new dataset is supported; in-place model/index migration is not implemented.

Application authorization plus composite constraints provide defense in depth. PostgreSQL row-level security is not enabled in this MVP; code must never query user-owned resources using unscoped arbitrary IDs.

Migration 2 preserves each existing chatbot’s selection by backfilling its legacy single base. The legacy column mirrors the first selection; all retrieval uses the junction table. Selection replacement validates all IDs before replacing links in one transaction under a chatbot row lock.
