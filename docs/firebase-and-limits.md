# Firebase authentication and API budgets

Implementation is ready, but no Firebase project credentials have been supplied.
The existing local demo remains in local-auth mode. Do not publicly deploy local mode
when Firebase is intended to be the authentication boundary.

## Configure a real project

1. Create a Firebase project in https://console.firebase.google.com/ (Analytics is optional).
2. Under Authentication > Sign-in method, enable Email/Password. Configure password
   policy, email enumeration protection, authorized domains, and verification/reset templates.
3. Register a Web app in Project settings. Copy its PUBLIC apiKey, authDomain, projectId
   and appId into the frontend's .env.local using the NEXT_PUBLIC_FIREBASE_* names
   in .env.example. Set NEXT_PUBLIC_AUTH_PROVIDER=firebase, then rebuild the frontend.
4. Configure the backend AUTH_PROVIDER=firebase and FIREBASE_PROJECT_ID to match.
   Supply Firebase Admin credentials using Application Default Credentials or
   FIREBASE_SERVICE_ACCOUNT_JSON in the host's server-only secret settings. Never put
   Admin credentials into NEXT_PUBLIC variables, GitHub source, Docker build args or chat.
   Creating/downloading service-account keys grants sensitive access; review it deliberately.
5. For the combined Compose stack, set AUTH_PROVIDER=firebase and the Firebase variables
   in rag-saas-deployment/.env. Compose forwards public web configuration as build arguments
   and keeps Admin credentials runtime-only. Rebuild the web and API containers.
6. Register with a disposable email, follow the verification link, then sign in. The app
   exchanges a fresh Firebase ID token for a revocable HTTP-only application session.
   An unverified account receives no app session. Firebase web state is in memory and
   cleared after exchange; the backend verifies current account validity on each request.
7. Verify disabled/revoked users cannot use existing sessions, old local passwords are
   rejected in Firebase mode, and Settings > Your API usage displays the correct quotas.

## Existing users

Migration 3 preserves users, memberships, documents and old session records. Firebase mode
rejects local-only sessions. A matching email NEVER automatically links a Firebase identity
to an existing local account. Such users receive ACCOUNT_LINK_REQUIRED; securely linking
requires independent verification of both identities by an administrator. No account-link
UI or automatic Firebase user import is provided in this change. Use a new demo email
for the first Firebase sign-in, or arrange a controlled identity migration.

## Limits (configurable backend environment settings)

| Setting | Default |
| --- | --- |
| USER_CHAT_DAILY_LIMIT | 20 |
| USER_UPLOAD_DAILY_LIMIT | 5 |
| USER_CHAT_PER_MINUTE | 5 |
| USER_UPLOAD_PER_MINUTE | 2 |
| GLOBAL_CHAT_DAILY_LIMIT | 200 |
| GLOBAL_UPLOAD_DAILY_LIMIT | 50 |
| MAX_EMBEDDING_CHUNKS_PER_DOCUMENT | 200 |
| GLOBAL_EMBEDDING_VECTORS_DAILY_LIMIT | 5000 |
| MAX_UPLOAD_MB | 10 |

One active chat request per user, even across conversations, is enforced by an expiring
database lease. Daily counters reset at midnight UTC. Counters live in PostgreSQL and are
atomic across replicas and restarts. They apply in local mode too. Rejected quota reservations
roll back all related counters and leases. Accepted attempts are charged even on model or
processing failure; logging out or deleting a document does not refund usage.

Uploads include new documents, replacement versions and manual retries. Worker embedding
batches additionally consume the global embedding-vector budget, including automatic retries.
The per-document cap is checked before embedding begins. Worker jobs may fail with
USAGE_LIMIT_EXCEEDED or DOCUMENT_CHUNK_LIMIT; retry after the budget resets or upload a smaller
document. A failed request's response includes Retry-After when HTTP 429 is returned.

These are request/vector-count ceilings, not exact token or monetary accounting. Provider
limits can be lower. Keep provider spend limits and output-token limits configured as well.
Firebase authentication does not eliminate abuse from multiple verified accounts; the global
budgets bound service-wide AI request volume. No App Check/CAPTCHA or billing is added here.
Store backups and clean expired counter rows periodically as the deployment grows.

## API

- POST /v1/auth/firebase with {"idToken":"..."}: recent verified Firebase sign-in exchange.
- GET /v1/me/limits: current user's chat/upload usage, configured limits and next reset time.
- Existing Bearer session and logout endpoints remain compatible. Local register/login are
  disabled when AUTH_PROVIDER=firebase. Swagger documents both new endpoints.

## Validation scope

Backend tests inject an identity-verifier test double and exercise real SQL and HTTP flows:
forged/unverified/stale tokens, disabled/revoked accounts, local-login bypass, email collisions,
quota races, persisted usage, per-user concurrency and ingestion chunk caps. They do not prove
live Firebase credentials or email delivery. Complete the real-project checks above before
claiming Firebase is active. Existing provider integrations remain unchanged by this task.
