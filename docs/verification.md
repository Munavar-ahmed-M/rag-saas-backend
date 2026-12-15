# Verification record

Verified locally on December 12, 2026, using Windows, Node.js 24.22.0 and npm 11.19.1.

## Automated checks

- `npm run typecheck`: passed.
- `npm test`: 22 tests passed against real in-memory PGlite PostgreSQL with pgvector. Models are deterministic doubles.
- `npm run build`: passed.
- Dependency installation reported zero known vulnerabilities at installation time. This is not a security audit.

Coverage includes migration idempotency and configuration mismatch, SQL rollback, configuration/vector validation, health/API reference, login/logout/expiry, tenant isolation, same-company constraints, owner/member permissions, real PDF extraction, cited answers, unsupported-answer handling, upload validation, replacement failure/retry, lease recovery, out-of-order versions, deletion and historical citations, deletion during generation, queued-job cancellation, overlapping-turn rejection, and lease release after model errors.

## Real-model smoke test

`npm run demo` passed against the local API on port 4310 using:

- Chat: `qwen3.5:4b`, reasoning disabled for this focused task.
- Embeddings: `all-minilm:22m`, 384 dimensions.
- Storage: persistent embedded PostgreSQL with pgvector.
- Source: `examples/leave-policy.txt`, synthetic policy data.

Question: How many annual leave days do full-time employees receive?

Answer: Full-time employees receive 24 paid annual leave days per calendar year.

The saved answer included a document/version/chunk citation, 367 input tokens, 34 output tokens, and approximately 3.8 seconds of end-to-end answer latency in this warm run. This single measurement is not a latency benchmark or accuracy evaluation. Initial model loading can take substantially longer.

## Remaining verification

- Docker/server PostgreSQL mode is implemented but was not exercised because Docker Desktop was not running.
- The included GitHub Actions workflow has not been executed on a remote repository.
- The example evaluation questions have not been scored as a full real-model benchmark.
- Public hosting, sustained load, production security, OCR, billing and a frontend remain outside this release.

## Swagger addition — December 13, 2026

- Added local Swagger UI at `/api-docs/` and `/docs` redirect.
- Expanded the OpenAPI contract with tags, request examples, response schemas, Bearer authorization, multipart upload guidance and configured upload limits.
- OpenAPI schema validation, public UI assets, local HTTP CSP, same-origin server configuration, and protected endpoint authentication are covered by four additional tests.
- `npm run check`: passed, including all 26 tests and the production build.
