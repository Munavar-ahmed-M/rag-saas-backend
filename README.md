# RAG SaaS Backend

A local-first portfolio project built with **TypeScript, Express, LangChain integrations, PostgreSQL, pgvector, and Ollama**. Create organizations, manage company knowledge bases, upload policies, and ask chatbots questions with source citations.

No paid model APIs are required. Your computer supplies the compute and storage. This is a development MVP, not a production hosting service.

## Quick start (Windows PowerShell)

Requirements: Node.js 22.13+ (tested on Node 24), npm, and a running Ollama installation.

```powershell
cd "$env:USERPROFILE/Desktop/rag-saas-backend"
npm ci
Copy-Item .env.example .env # First setup only; preserve your existing configuration.
ollama pull all-minilm:22m
ollama pull qwen3.5:4b     # Skip if already installed.
npm run dev
```

The API binds to **http://127.0.0.1:4310**. If that port is occupied, change `PORT` in `.env`.

- `GET /health`: process liveness.
- `GET /ready`: database readiness. Model availability is checked separately.
- `GET /api-docs/`: interactive Swagger UI, served with local assets. `/docs` redirects here.
- `GET /openapi.json`: OpenAPI contract; import into Postman or other tooling.
- `GET /v1/system/models`: authenticated model availability/configuration.

The default embedded mode uses **PGlite: actual PostgreSQL compiled to WebAssembly**, with pgvector. Data persists under `data/postgres`; uploaded files are under `data/uploads`. Only run **one API process** against an embedded data directory. The background worker runs inside that process.

In a second terminal, run the complete demonstration:

```powershell
npm run demo
```

It registers a unique development account, creates an organization/company/knowledge base, uploads the included synthetic policy, waits for ingestion, and asks a leave question. It prints the answer and citation metadata. Demo data is retained locally, so repeated runs create additional demo accounts and organizations. Session tokens are deliberately not printed.

## Use the API manually

```powershell
$base = 'http://127.0.0.1:4310'
$account = Invoke-RestMethod "$base/v1/auth/register" -Method Post -ContentType 'application/json' -Body (@{
  email = 'owner@example.test'
  password = 'Choose-your-own-long-passphrase!'
  displayName = 'Project Owner'
} | ConvertTo-Json)
$headers = @{ Authorization = "Bearer $($account.token)" }
$org = Invoke-RestMethod "$base/v1/organizations" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"My Organization"}'
$company = Invoke-RestMethod "$base/v1/organizations/$($org.id)/companies" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"Company A"}'
$kb = Invoke-RestMethod "$base/v1/companies/$($company.id)/knowledge-bases" -Method Post -Headers $headers -ContentType 'application/json' -Body '{"name":"Policies"}'
```

For uploads use Postman multipart form data: `file` is required and `title` is optional. See `scripts/demo.ts` for a complete runnable JavaScript client flow.

Authentication uses opaque Bearer session tokens, not JWTs. Passwords are scrypt-hashed; only token hashes are stored in the database. Sessions expire after seven days by default; logout revokes the current session.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Watch and restart the TypeScript API |
| `npm run typecheck` | Strict TypeScript validation |
| `npm test` | Real embedded PostgreSQL/pgvector integration tests with deterministic model doubles |
| `npm run build` | Compile production JavaScript to `dist/` |
| `npm start` | Run the compiled backend |
| `npm run check` | Type checking, tests, then production build |
| `npm run db:migrate` | Apply transactional versioned migrations; stop embedded API first |
| `npm run demo` | Real-model end-to-end demonstration against the running API |
| `npm run worker` | Standalone ingestion worker, server PostgreSQL mode only |

Migrations run automatically at API/worker startup. Never run a separate migration process against an embedded directory while the API is running.

## Server PostgreSQL mode

Start Docker Desktop, then:

```powershell
docker compose up -d
```

Set `DATABASE_MODE=postgres` and the corresponding `DATABASE_URL` in `.env`, then start the API. The included Compose credentials are for local development only. The database port binds to loopback.

For a separate worker, set `WORKER_ENABLED=false` on the API and run `npm run worker` in another terminal. API and worker must use identical RAG configuration and access the same upload directory. Multiple server workers claim jobs using row locks and leases.

Embedded and server mode do **not** automatically share or transfer data. Use a fresh server database and re-upload demo documents when switching modes. Automated tests exercise the embedded PostgreSQL path; Docker/server deployment should receive a separate integration run before use.

## Retrieval and document lifecycle

1. Validate file type/size and store it with a generated filename.
2. Extract UTF-8 text or PDF text with page numbers.
3. Split recursively into small character-bounded chunks with overlap.
4. Generate local embeddings in batches and validate dimensions and numeric values.
5. Atomically publish chunks, embeddings, and the active document version.
6. Restrict retrieval by organization, chatbot-linked knowledge bases, active version, and company state.
7. Rank using cosine similarity plus a small PostgreSQL full-text relevance contribution.
8. Ask Ollama for a structured answer and source numbers; reject absent/out-of-range citations.
9. Recheck source versions before saving the answer and citation snapshots.

The query currently ranks all eligible chunks exactly. An HNSW index is created for future scale, but the tenant-safe exact query deliberately does not depend on approximate candidate filtering. This is suitable for small datasets; benchmark and redesign retrieval before large-scale hosting. The lexical/vector combination is a simple baseline, not a tuned fusion or reranking system.

Replacement failures preserve the previous active version. Out-of-order ingestion cannot roll a document back to an older version. Worker leases recover abandoned jobs; transient embedding failures retry up to three attempts. A failed job can be manually retried after correcting the cause.

Deletion immediately excludes a document and removes its indexed chunks/vectors. Original file cleanup is attempted immediately and retried by the worker if necessary. Historical conversations and citation labels remain. **Existing answer text can still contain facts from a deleted document**; conversation erasure/retention is a separate future feature.

## Configuration boundaries

- `CHAT_MODEL` can change between restarts if the replacement model supports structured output.
- Embedding model/dimensions and chunk settings are fingerprinted in the database. Startup rejects a mismatch. Restore the original values or use a **new database/data directory and re-ingest**. This MVP does not perform in-place embedding migrations.
- `MIN_SIMILARITY` is a heuristic retrieval threshold, not a calibrated confidence score. Tune it with reviewed questions.
- Chunk sizes are characters, not tokens. The default is intentionally small for MiniLM; extraction or embedding fails rather than silently truncating oversized inputs.
- No LangSmith account, tracing, hosted agent service, or paid model key is required. Do not enable external tracing for private policies without considering where data will go.

## Current limits

- English TXT and text-based PDF only; no OCR, DOCX, connectors, or arbitrary web fetching.
- All members of an organization can access all its companies, documents, and conversations. Owners control membership.
- Each chatbot connects to 1–20 knowledge bases from the same company. Model selection is operator configuration, not a customer endpoint.
- Conversations persist for history, but each question is answered independently. Ambiguous follow-ups should restate their subject.
- Chat responses are non-streaming; question length is capped at 500 characters.
- Lists return up to 100 rows; message history returns the first 100 messages. Cursor pagination is future work.
- Grounding instructions and citation validation reduce errors but cannot prove an answer is entailed by its sources. Prompt-injection resistance and answer quality need real-model evaluation.
- Tokens are recorded when Ollama supplies usage metadata; missing counts are not zero-cost estimates. Embedding token totals and failed-request accounting are not aggregated in this release.
- No billing, trial enforcement, public widget, anonymous browser access, or retention controls.

## Connect a company frontend

Create a chatbot in Groundwork, connect its knowledge bases, and wait for each document to finish processing. Open `/api-docs/` on your running Groundwork backend and use the **Integrations** section. Authorize `bearerAuth` with an organization owner's Groundwork session token, then call `PUT /v1/chatbots/{chatbotId}/integration-key`. Save the returned `apiKey` in the company application's server environment. Issuing a key again replaces the previous one. Use `DELETE` on the same path to revoke it.

Use the running Groundwork backend URL as `GROUNDWORK_API_URL`, the selected chatbot's ID as `GROUNDWORK_CHATBOT_ID`, and the issued key as `GROUNDWORK_CHATBOT_KEY`. These are server variables. Keep the key out of browser code and variables prefixed with `NEXT_PUBLIC_`.

The company application needs a server route such as `POST /api/policy-chat`. Have that route check the company's own user session and confirm the user can access the documents covered by this chatbot. Then call Groundwork from that route:

```ts
// Inside the company's authenticated server route, after validating the question.
const response = await fetch(
  `${process.env.GROUNDWORK_API_URL}/v1/integrations/chatbots/${process.env.GROUNDWORK_CHATBOT_ID}/ask`,
  {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.GROUNDWORK_CHATBOT_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
    cache: "no-store",
  },
);
// The route can forward the JSON response and HTTP status to its browser.
return Response.json(await response.json(), { status: response.status });
```

The browser calls the company's route with no Groundwork credentials:

```ts
const response = await fetch("/api/policy-chat", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ question: "How much paid annual leave do full-time employees get?" }),
});
if (!response.ok) throw new Error(`Chat request failed (${response.status})`);
const { answer, citations, abstained } = await response.json();
```

The response includes `answer`, `abstained`, and citations with document title, page, version, and section. Questions are limited to 500 characters and answered independently. Each successful request is saved in Groundwork's chatbot conversation history. Integration calls use the key issuer's chat quota and Groundwork's global request budget. The company application can add its own per-user limits to share that quota among its users.
- Uploaded PDFs are parsed in-process. Add isolated resource-limited parsing, stronger abuse controls, HTTPS, and operational monitoring before accepting public traffic.

## Project layout

```text
src/
  app.ts                    Middleware and feature-router composition
  server.ts                 API lifecycle
  worker.ts                 Standalone worker entrypoint
  migrate.ts                Migration command entrypoint
  config/env.ts             Environment validation
  database/
    database.ts             Embedded/server PostgreSQL adapters
    migrations.ts           Versioned schema and configuration guard
  common/                   Errors, request logging, validation, access checks
  docs/openapi.ts           API reference
  modules/
    auth/                   Routes, controllers, schemas, services, auth middleware
    organizations/          Organization, membership and usage routes
    companies/              Company routes
    knowledge-bases/        Knowledge-base routes
    documents/              Upload/version routes and document service
    ingestion/              Job status/retry routes and worker loop
    chatbots/               Chatbot configuration routes
    chat/                   Conversation routes and RAG service
    ai/                     LangChain/Ollama model provider
test/                       HTTP and real-SQL integration tests
scripts/demo.ts             Real-model demonstration
examples/                   Synthetic policy and evaluation questions
docs/                       Requirements, database design and SDLC roadmap
```

## References

- [LangChain TypeScript Ollama chat](https://docs.langchain.com/oss/javascript/integrations/chat/ollama)
- [LangChain TypeScript Ollama embeddings](https://docs.langchain.com/oss/javascript/integrations/embeddings/ollama)
- [PGlite pgvector extension](https://pglite.dev/extensions/)
- [pgvector](https://github.com/pgvector/pgvector)
- [MiniLM Ollama model](https://ollama.com/library/all-minilm)

## Feature-folder organization

Start at `src/app.ts` to see middleware and router registration. Each folder under
`src/modules/` owns one feature's endpoints. Authentication demonstrates the layers:

```text
auth/
  auth.routes.ts       URL paths and rate limits
  auth.controller.ts   HTTP request/response handling
  auth.schemas.ts      Zod input validation and input types
  auth.service.ts      Registration, login and session persistence
  auth.middleware.ts   Bearer session authentication and current-user helper
  auth.security.ts     Password hashing and token helpers
```

Shared ownership checks live in `src/common/access.ts`; database connections and
migrations live in `src/database/`. Document ingestion and RAG logic live alongside
their feature modules. Smaller CRUD features keep their handlers in their route
files until their complexity warrants additional controller/service layers.

## Swagger UI

With the backend running, open **http://127.0.0.1:4310/api-docs/**.
The UI also works on your configured host and port, using a relative server URL.

1. Expand Authentication and use `POST /v1/auth/register` (or login) with Try it out.
2. Copy `token` from the response and click Authorize at the top.
3. Paste only the token; Swagger adds the `Bearer` prefix automatically.
4. Create an organization, company and knowledge base, copying returned IDs into subsequent requests.
5. Upload a document using the file picker. Poll its ingestion job until succeeded.
6. Create a chatbot with `knowledgeBaseIds` containing the selected knowledge-base IDs, create a conversation, then post a message.

Endpoint groups include request examples, UUID path inputs, response models, error
schemas, upload limits and document/job lifecycle descriptions. No external Swagger
validator or CDN is used. Tokens are held in memory, not persisted across reloads.
Logout revokes the session server-side; clear the Authorize field before switching accounts.

The source specification is `src/docs/openapi.ts`, shared models are in
`src/docs/schemas.ts`, and UI mounting is in `src/docs/swagger.ts`. Contract tests
validate the OpenAPI document and public UI/assets without weakening API authentication.

## Multiple knowledge bases

Create or edit a chatbot with `knowledgeBaseIds: ["<policies-id>", "<travel-id>"]`.
POST `/v1/companies/{companyId}/chatbots` also requires `name`.
PATCH `/v1/chatbots/{chatbotId}` replaces the full selection when this array is supplied;
omitting it preserves existing links. Select 1–20 distinct bases from the same company.
Responses include `knowledge_base_ids` in selection order. The deprecated `knowledgeBaseId`
request alias and `knowledge_base_id` response (first selected base) remain compatible;
do not send both request fields.

Migration 2 automatically backfills old assignments into `chatbot_knowledge_bases`.
Retrieval ranks chunks across the selected bases together, using the existing shared TOP_K.
New questions in existing conversations use the current selection. Historical citations
remain visible, and new citations include the knowledge-base ID and name. Answers in flight
are discarded if any evidence base is disconnected before persistence.

## Docker and deployment learning

See [the deployment lesson](docs/deployment-learning.md) for local Docker, GitHub CI, hosting constraints and the optional disabled CD workflow. Start locally with: docker compose -f compose.app.yaml up --build -d. The Docker API uses port 4312 and a separate persistent database volume.


Firebase authentication and API limits: see docs/firebase-and-limits.md. Firebase mode requires project configuration; API budgets apply in both auth modes.

