# MVP requirements and acceptance criteria

## Objective

Build a runnable, zero-paid-API RAG portfolio backend. An organization manages companies, each with knowledge bases and chatbots. Users upload policies and receive grounded answers with citations. The first release is local development software; commercial SaaS operations follow later.

## Actors and ownership

- A user may join multiple organizations.
- An organization has one initial owner and any number of registered member users.
- Owners add/remove members. Every member can manage all company resources in that organization.
- A company belongs to one organization; a knowledge base belongs to one company.
- A chatbot selects 1–20 distinct knowledge bases from the same company; edits replace this selection atomically.
- Conversations belong to the chatbot's organization and are visible to all organization members.

## Acceptance matrix

| ID | Requirement | Implemented acceptance behavior |
| --- | --- | --- |
| FR-01 | Authentication | Register/login issue expiring opaque sessions; logout revokes session; passwords are hashed |
| FR-02 | Organizations | Create/list organizations; owner can add/remove already registered members |
| FR-03 | Companies | Create/list/update/archive and restore companies; archived companies are excluded from retrieval |
| FR-04 | Knowledge bases | Create/list/rename collections within a company |
| FR-05 | Uploads | PDF/TXT multipart uploads validated by extension/content/size and assigned generated storage names |
| FR-06 | Ingestion | Persistent jobs extract, chunk, embed and atomically publish a version; status available through API |
| FR-07 | Lifecycle | Replacements keep old version active until successful; deletion excludes content immediately |
| FR-08 | Chatbots | Create/list/update/archive chatbots; same-company knowledge-base assignment enforced |
| FR-09 | Grounded answers | Retrieve only eligible active documents, return source metadata, abstain without usable citations |
| FR-10 | History | Persist complete successful turns and citation snapshots; history API capped at first 100 messages |
| FR-11 | Recovery | Expired leases recover; transient model failures retry; manual retry for failed jobs; unique chunks prevent duplication |
| FR-12 | Usage | Per-answer model/configuration, latency and retrieval counts; organization aggregates; usage counts optional |

## Nonfunctional requirements

- Organization access is checked before uploads, resource reads, edits, job access, and chat. Retrieval also explicitly scopes organization and knowledge-base ownership.
- Composite foreign keys enforce tenant and company relationships in PostgreSQL.
- Model-bound evidence is marked untrusted; citation IDs are validated and documents rechecked before answer persistence.
- Upload limits default to 10 MiB and extracted text to 2 million characters. Question length defaults to a fixed 500-character API constraint.
- Parameterized SQL, Zod validation, security headers, request identifiers, basic IP rate limits, and content-free request logs are included.
- Embedded database transactions are serialized; server PostgreSQL uses connection-bound transactions.
- No production latency/accuracy claim is made. Review real-model results on representative documents before setting targets.

## Deferred scope

Billing and 30-day trials; API keys and public widgets; company-specific member permissions; OCR/DOCX; model-selection UI; semantic chunking; rerankers and LangGraph workflows; automatic strategy recommendations; streaming; semantic evaluation automation; retention and conversation deletion; hosted deployment and scale testing.

## Quality evidence

`npm run check` validates types, real embedded PostgreSQL/pgvector behavior, HTTP integration tests, and compilation. Test model doubles are deterministic and do not establish model answer quality. `npm run demo` exercises real local models using synthetic policy text. `examples/evaluation.json` is a starter reviewed-question set, not a published benchmark.
