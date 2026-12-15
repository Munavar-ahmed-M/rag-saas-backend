# Deployment lesson for this RAG backend

We are deploying the Express backend. The Next.js frontend remains a separate app.
The first deployment is local Docker on port 4312. Your existing backend uses 4311.
GitHub CI and public cloud deployment need account/repository setup before they can run.

## 1. Understand the moving parts

| Term | Meaning in this project |
| --- | --- |
| Dockerfile | Recipe that installs Node dependencies, compiles TypeScript and defines how to start the server |
| Image | Built application package, named `rag-saas-backend:local` |
| Container | Running instance of that image |
| Compose | YAML describing the container, ports, settings and disk volume |
| Volume | Storage outside a container's writable layer, preserving the database and uploads across container replacement |
| CI: continuous integration | GitHub automatically installs, typechecks, tests, builds and checks the container for each push/PR |
| Continuous delivery | A tested release is ready, with a manual decision before deploying |
| CD: continuous deployment | Successful changes automatically start a deployment to a server |

```mermaid
flowchart LR
  A[Change TypeScript] --> B[Push to GitHub]
  B --> C[CI: typecheck, tests, build]
  C --> D[CI: build Docker image and check readiness]
  D --> E[CD: request deployment of tested commit]
  E --> F[Cloud builds and starts container]
  F --> G[Verify ready endpoint and a real chat]
```

CI failure prevents the optional CD workflow from requesting a deployment.
A successful deployment request is not proof that the new server started: check deployment
events, `/ready`, and a real chatbot question afterward.

## 2. Run Docker locally

Open Docker Desktop and wait until its engine is running. In PowerShell:

```powershell
cd "$env:USERPROFILE\Desktop\rag-saas-backend"
docker compose -f compose.app.yaml up --build -d
docker compose -f compose.app.yaml ps
Invoke-RestMethod http://127.0.0.1:4312/ready
docker compose -f compose.app.yaml logs --tail 50 api
```

Open Swagger at http://127.0.0.1:4312/api-docs/.
`--build` builds the image; `-d` runs the container in the background.
The mapping `127.0.0.1:4312:8080` means host port 4312 forwards to container port 8080,
and only your computer can connect directly. The app listens on `0.0.0.0` inside the container.

The Dockerfile builds TypeScript in one stage and copies only compiled output and runtime
dependencies into the final image. It runs as the unprivileged `node` user. The `.dockerignore`
keeps `.env`, existing databases/uploads and installed packages out of the build context.
Runtime settings belong in Compose or the host's environment settings, not in the image.

The Compose volume holds BOTH the embedded database and uploaded files in `/app/data`.
This is a new empty database: the Docker app will not automatically show your existing accounts.
Never run two embedded database servers against the same data folder. Keep one API replica
for this embedded mode. Migrating to managed PostgreSQL and shared object storage is a later step.

The AI models remain in the existing host Ollama installation. `localhost` inside a container
means that container, not Windows, so Compose uses `http://host.docker.internal:11434`.
`/ready` checks the database, not model readiness. After registering a disposable test account,
check `/v1/system/models` in Swagger and test an upload/chat. If Ollama cannot be reached,
inspect its host binding/firewall; do not expose its unauthenticated API to the public internet.

To stop containers while preserving the volume:

```powershell
docker compose -f compose.app.yaml down
```

Do not add `--volumes`/`-v`: that deletes the named data volume. A volume is persistence,
not a backup. Back up the database and uploads consistently before cloud migrations.

To point the local Next.js app at Docker later, change its server-only `BACKEND_URL` in
`.env.local` to `http://127.0.0.1:4312`, then restart Next.js. This has not been changed automatically.

## 3. Create your first GitHub repository

Create a GitHub account if needed. Create an empty private repository named `rag-saas-backend`.
Do not initialize it with a README, because the project already has one. Copy its HTTPS URL.
If Git has no author name/email configured, set those deliberately before committing.

```powershell
cd "$env:USERPROFILE\Desktop\rag-saas-backend"
git init -b main
git status --short
git add .
git diff --cached --stat
git diff --cached --name-only
# Confirm .env, data and node_modules are absent from the staged list.
git commit -m "Add RAG backend with Docker and CI"
git remote add origin https://github.com/YOUR_USERNAME/rag-saas-backend.git
git push -u origin main
```

Replace `YOUR_USERNAME`; do not paste an API key or password into the remote URL.
Authenticate using GitHub's normal browser/credential flow. Keep `.env.example` public-safe.
These commands assume this Desktop project is not already a Git repository.

## 4. Watch CI run

On GitHub open the repository's **Actions** tab, then **Backend CI**.
The workflow lives in `.github/workflows/ci.yml`:

1. `checkout` downloads the commit onto a temporary runner.
2. `setup-node` installs Node 24 and configures the npm cache.
3. `npm ci` installs exactly the lockfile dependencies.
4. `npm run check` typechecks, runs tests and compiles TypeScript on Linux and Windows.
5. Only after both pass, a Linux job builds the Docker image.
6. It starts that image, checks `/ready`, confirms a non-root user and verifies excluded files.

CI uses deterministic test models for regression tests; it does not download Ollama or prove
real-world answer quality. The Docker smoke check validates runtime/database startup.
CI is prepared locally but has not run on GitHub until you push. Private repository usage
is subject to your GitHub Actions plan allowance; check billing settings before extensive use.

## 5. Choose hosting for the whole system

Your app needs CPU/RAM for Node AND Ollama, persistent storage for the embedded database,
uploads and model files, and HTTPS for browser access. Hosting Node alone does not host the models.
The local Ollama address cannot be used from an unrelated cloud machine.

For zero-budget learning, local Docker is the dependable starting point.
For a possible public free demo, investigate an Oracle Cloud Always Free Ampere A1 VM.
The current published allowance for an Always Free tenancy is 2 OCPUs/12 GB RAM total;
capacity may be unavailable and idle instances may be reclaimed. Signup/account verification
and free-eligible resource availability must be checked in your account. CPU inference latency
must be measured; the allowance does not guarantee acceptable model performance.
Source: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

Render is simpler for learning managed deployments, but its free web service has no persistent
disk and sleeps after inactivity. It is not a suitable unchanged home for this full RAG stack.
To use Render properly, first arrange persistent database/file storage AND a private reachable
model service. Attached persistent disks require paid compute. A free Node service plus hosted
APIs is a different architecture and requires provider/storage changes to this code.
Sources: https://render.com/docs/free and https://render.com/docs/disks

Do not provision a paid service just to complete this lesson. Pick the host after reviewing
its complete storage, inference and compute requirements. No public cloud resources have been created.

## 6. Learn the prepared CD example

`.github/workflows/cd-render.yml` is an OPTIONAL, DISABLED Render example. It does nothing
until the repository variable `ENABLE_RENDER_CD` is exactly `true`. Leave it disabled for now.
It is specific to Render; an Oracle VM needs a different delivery setup.

If you later choose Render and solve storage/model hosting:

1. Create a Docker web service connected to the backend repository and branch `main`.
2. Set `HOST=0.0.0.0`, the platform's `PORT`, and your actual model/database/storage settings.
   For embedded mode mount a persistent disk at `/app/data`, set `DATA_DIR=/app/data`, and keep
   a single replica. Never deploy embedded mode on an ephemeral free disk with real data.
3. Set health-check path `/ready`. The image starts migrations at runtime when storage is available.
4. Perform and verify the first manual deployment before enabling automatic deployment.
5. Create the GitHub environment `production`. Store the service's secret deploy-hook URL
   as its environment secret `RENDER_DEPLOY_HOOK`; never commit or share the URL in chat.
6. Turn Render auto-deploy OFF when using the hook workflow, to avoid duplicate deployments.
7. Set repository variable `ENABLE_RENDER_CD=true` only when ready.
8. A successful **push** CI run on `main` triggers CD. Pull requests cannot trigger that job.
   It requests the exact tested commit SHA. Review Render's Events afterward and test `/ready`
   plus an authenticated upload/chat. Turning the variable off disables future CD requests.

Alternatively, skip the hook workflow and use Render's built-in **After CI Checks Pass**
auto-deploy setting. Choose one automatic mechanism.
Sources: https://render.com/docs/deploy-hooks and https://render.com/docs/deploys

## 7. Operate and roll back

Record the deployed commit SHA. Keep logs, verify health, monitor disk space, and back up
database/uploads together. Re-deploying a previous image/commit restores code; it does not
automatically undo database migrations. Confirm schema compatibility before rollback.
The current Docker lesson binds only loopback. Public hosting additionally needs HTTPS,
an appropriate reverse proxy, deliberate proxy/rate-limit configuration and backups.
Do not publicly expose PostgreSQL or Ollama. Do not run a public repository's untrusted
pull requests on a self-hosted runner with access to your server.

Your next learning action: inspect `Dockerfile`, run the commands in section 2, then create
the private GitHub repository in section 3 and watch the first CI run. Cloud CD comes after
choosing and preparing a host with suitable persistence and model compute.
