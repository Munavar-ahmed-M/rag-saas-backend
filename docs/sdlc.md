# SDLC roadmap

## Delivered baseline

1. Requirements: actors, ownership, MVP scope and acceptance criteria recorded in `requirements.md`.
2. Design: PostgreSQL schema, document lifecycle, model provider boundary and API reference.
3. Implementation: TypeScript/Express backend, embedded/server database adapters, authentication, resource APIs, ingestion and grounded chat.
4. Verification: strict type checking, embedded PostgreSQL/pgvector HTTP integration tests and production build; real-model demo script.

The backend is a starting implementation for learning and iteration. A commercial release and frontend are not delivered by this milestone.

## Suggested next milestones

| Milestone | Scope | Exit criteria |
| --- | --- | --- |
| A | Walk through the backend together | Explain request middleware, routes, services, SQL transactions and worker lifecycle |
| B | Improve answer evaluation | Run reviewed questions with real models; inspect retrieval hits, source accuracy, abstention and latency |
| C | Add frontend | Register/login, company dashboard, upload status, chatbot playground and citation viewer |
| D | Improve usability | Cursor pagination, streaming, follow-up question handling, configuration preview |
| E | Add LangGraph selectively | A bounded retrieval/rewrite workflow improves measured results over the baseline |
| F | Prepare pilot | Server PostgreSQL verification, deployment, backups/restore, quotas, account recovery, retention and operational limits |
| G | Commercial SaaS | Billing/trials, scoped public integrations, provider options and stronger tenant access controls |

## Definition of done for a change

- Acceptance behavior is explicit and the code addresses it.
- Input/authorization/lifecycle implications are considered.
- Relevant tests pass and `npm run check` succeeds.
- Documentation reflects behavior and remaining limits.
- Resume claims describe what was implemented and measured; do not invent customer counts, scale, or answer-accuracy percentages.

## Resume starter

Built a multi-tenant RAG backend using TypeScript, Express, PostgreSQL/pgvector and local Ollama models, with document versioning, recoverable ingestion jobs, session authentication, tenant-scoped retrieval and persisted source citations. Validated lifecycle and authorization behavior through HTTP integration tests against embedded PostgreSQL.
