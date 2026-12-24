# Automated GitHub Repo & PR Reviewer Bot — MERN Architecture Blueprint

**Status:** Architecture only — no implementation code in this document.
**Stack:** MongoDB Atlas · Express.js · React (Vite) · Node.js, TypeScript strict throughout.
**Canonical naming:** collections `users`, `repositories`, `reviewJobs`, `reviewRuns`, `reviewComments`, `diffCache`, `webhookDeliveries`; API base `/api/v1`; severities `critical | warning | suggestion`.

## Contents

1. System Architecture
2. Monorepo Folder Structure
3. Database Schema Design
4. Express API, Middleware & Webhook Contract
5. Diff Chunking & `.reviewrules` Strategy
6. Security, Reliability & Scalability Plan
7. Phased Implementation Roadmap

---

## 1. System Architecture

The Automated GitHub Repo & PR Reviewer Bot is a split-deployed MERN application with two independently deployable halves and one asynchronous processing core. The client is a React, Vite, and TypeScript (strict mode) single-page application using React Router for navigation, TanStack Query for all server state, Tailwind CSS for styling, shadcn/ui for accessible primitives, and Recharts for analytics. The server is a Node.js and Express application in TypeScript (strict mode), organised strictly as routes → controllers → services → models, backed by MongoDB Atlas through Mongoose. The two halves communicate only over a versioned JSON API whose base path is `/api/v1`; the client never talks to GitHub, MongoDB, or an LLM provider directly, and no secret ever reaches the browser.

Three inbound channels drive the system. First, a human user signs in with GitHub OAuth, connects repositories, and reads results in the dashboard. Second, GitHub sends signed webhook deliveries when a pull request is opened, synchronised with new commits (`synchronize`), or reopened, and when commits are pushed to a tracked branch; the server verifies, deduplicates, enqueues, and acknowledges each delivery with HTTP 202 before doing any expensive work. Third, a visitor with no GitHub account enters a seeded demo mode that exercises the full dashboard against synthetic data. All review work — fetching diffs, filtering noise, consulting the cache, calling the LLM, and posting results back to GitHub — happens asynchronously in a Mongo-backed worker, so webhook latency is decoupled from LLM latency and a slow or failing provider can never cause GitHub to time out or redeliver.

The architectural decisions that shape this design are recorded as numbered Architecture Decision Records under `docs/adr/`, following the lightweight Nygard format (Context, Decision, Alternatives Considered, Consequences) with an index README, per the ECC architecture-decision-records convention. The load-bearing decisions are: a Mongo-backed job queue behind a narrow interface that BullMQ can later replace without touching callers; a provider-neutral LLM adapter covering Gemini, Anthropic, and OpenAI behind one structured-output contract; a SHA-256-keyed diff cache so identical diffs are never reviewed twice; JWT sessions in HttpOnly, SameSite cookies rather than browser-readable storage; Zod validation at every trust boundary (environment, request bodies, query strings, webhook payloads, LLM output, and the `.reviewrules` file); and split deployment, with the static client on Vercel or Netlify and the long-lived server plus worker on Render, Railway, or Fly.io.

### 1.1 Architecture Diagram

```mermaid
flowchart TD
    subgraph ClientTier["Client tier — Vercel / Netlify (static)"]
        SPA["React + Vite + TS strict SPA<br/>React Router · TanStack Query<br/>Tailwind · shadcn/ui · Recharts"]
    end

    subgraph ServerTier["Server tier — Render / Railway / Fly.io"]
        API["Express API /api/v1<br/>routes → controllers → services → models<br/>Zod validation · JWT cookie auth"]
        WH["Webhook receiver<br/>signature verify · dedupe · enqueue · 202"]
        WORKER["Async worker<br/>claim → diff → filter → cache → LLM → post"]
        QUEUE["Job queue interface<br/>Mongo-backed now · BullMQ swap later"]
        LLM["LLM adapter<br/>Gemini / Anthropic / OpenAI<br/>one structured-output contract"]
        GHCLIENT["GitHub client service<br/>OAuth · REST · diff fetch · comment posting"]
    end

    subgraph DataTier["Data tier — MongoDB Atlas (Mongoose)"]
        USERS[("users")]
        REPOS[("repositories")]
        JOBS[("reviewJobs")]
        RUNS[("reviewRuns")]
        COMMENTS[("reviewComments")]
        CACHE[("diffCache")]
        DELIVERIES[("webhookDeliveries")]
    end

    GH["GitHub<br/>OAuth · Webhooks · REST API"]
    PROVIDER["LLM provider API"]

    SPA -->|"HTTPS JSON, JWT HttpOnly SameSite cookie"| API
    SPA -->|"demo token, seeded data only"| API
    GH -->|"PR opened / synchronize / reopened, push<br/>signed deliveries"| WH
    WH --> DELIVERIES
    WH --> QUEUE
    QUEUE --> JOBS
    WORKER -->|"claim with lease + heartbeat"| JOBS
    WORKER --> GHCLIENT
    GHCLIENT <-->|"OAuth exchange, diffs, PR comments"| GH
    API --> GHCLIENT
    WORKER --> CACHE
    WORKER --> LLM
    LLM --> PROVIDER
    WORKER --> RUNS
    WORKER --> COMMENTS
    API --> USERS
    API --> REPOS
    API --> RUNS
    API --> COMMENTS
    API --> JOBS
```

### 1.2 Component Responsibilities

| Component | Responsibility | Explicitly not responsible for |
|---|---|---|
| React SPA (client) | Repository management UI; review history with severity filtering; diff viewer with inline annotations anchored to file and line; analytics charts (severity mix, review volume, latency, cache hit rate) via Recharts; demo-mode entry and read-only seeded exploration. Holds only ephemeral UI state; all server state lives in the TanStack Query cache. | Holding secrets, calling GitHub or LLM APIs, deciding review outcomes, persisting anything beyond query cache and UI preferences. |
| Express API (`/api/v1`) | Authentication (GitHub OAuth callback, JWT cookie issue/verify, demo token), repository CRUD and enable/disable toggles, review history and detail reads, analytics aggregation reads, health and readiness endpoints. Validates every input with Zod before a controller runs. | Running reviews inline, blocking on LLM calls, accepting unsigned webhooks. |
| Webhook receiver | Verifying the GitHub HMAC signature against `GITHUB_WEBHOOK_SECRET` using the raw request body, recording each delivery in `webhookDeliveries`, deduplicating on the GitHub delivery ID, filtering to supported events (pull request opened/synchronize/reopened, push), enqueueing a job, and returning 202 immediately. | Fetching diffs, calling the LLM, posting comments, or any work whose duration depends on a third party. |
| Job queue (interface + Mongo implementation) | Durable enqueue, atomic claim with a lease, heartbeat, retry with backoff, dead-letter terminal state, and stale-lease recovery. The interface is deliberately small so a BullMQ implementation can replace the Mongo one without changing producers or the worker. | Business logic; it moves opaque job payloads only. |
| Async worker | The review pipeline: load repository and credentials, fetch the PR or push diff, parse and filter it, apply `.reviewrules`, consult `diffCache`, call the LLM adapter on a cache miss, validate structured output with Zod, persist `reviewRuns` and `reviewComments`, and post the PR summary comment, inline comments, and changelog entry back to GitHub. Idempotent per job so a retry never double-posts. | Serving HTTP, owning session state, or assuming it is the only worker instance. |
| Diff parser and filter | Splitting unified diffs into per-file hunks with line mapping for annotations; excluding binary files, lockfiles, minified assets, generated artifacts, and vendored paths before anything reaches the LLM; enforcing size budgets per file and per review. | Judging code quality; it only decides what is reviewable. |
| `.reviewrules` handling | Fetching the repository's optional `.reviewrules` file, validating it with Zod, and applying its include/exclude globs, severity floor, focus areas, and custom instructions to the review. Invalid rules degrade to defaults with a recorded warning, never to a failed review. | Executing anything from the repository; the file is data, never code. |
| LLM adapter | One internal contract — structured review in, structured findings out — with interchangeable Gemini, Anthropic, and OpenAI implementations selected by `LLM_PROVIDER`, `LLM_API_KEY`, and `LLM_MODEL`. Owns prompt assembly, timeouts, provider error mapping, and output-shape enforcement. | Persistence, GitHub access, or trusting unvalidated model output. |
| Diff cache (`diffCache`) | Storing validated review results keyed by the SHA-256 hash of the normalised, filtered diff plus the effective rules version, so re-pushes of identical content and duplicate deliveries cost no LLM call. | Caching unvalidated output or results computed under different rules. |
| GitHub client service | OAuth code exchange, user and repository listing, webhook registration and removal, diff and file-content fetching, and posting summary comments, inline review comments, and changelog updates. Decrypts stored tokens only at call time. | Exposing tokens to controllers' responses, the client, or logs. |
| MongoDB Atlas (Mongoose) | System of record for the seven canonical collections: `users`, `repositories`, `reviewJobs`, `reviewRuns`, `reviewComments`, `diffCache`, and `webhookDeliveries`. Unique indexes enforce deduplication and cache-key uniqueness at the storage layer, not just in application code. | Queue semantics beyond what the queue interface requires; no cross-collection transactions on hot paths. |
| Demo seeder | Creating a self-contained seeded dataset (demo user, repositories, runs, comments, analytics history) that the demo token can read, isolated from real users' data by ownership scoping on every query. | Writing to GitHub or invoking the LLM. |

### 1.3 Key Flows

**Webhook flow (pull request or push → posted review).**

1. A pull request is opened, synchronised, or reopened — or commits are pushed — in a connected repository, and GitHub POSTs a signed delivery to the server's webhook endpoint.
2. The receiver captures the raw body, verifies the HMAC signature against `GITHUB_WEBHOOK_SECRET`, and rejects unsigned or mis-signed deliveries before any parsing is trusted.
3. The delivery is recorded in `webhookDeliveries` keyed by GitHub's delivery ID; if that ID already exists, the delivery is acknowledged as a duplicate and processing stops, making GitHub redeliveries harmless.
4. Unsupported event types and actions are recorded and acknowledged without enqueueing; supported events are validated with Zod and matched to an enabled record in `repositories`.
5. A job is enqueued through the queue interface into `reviewJobs`, carrying the repository, event type, pull request number or push range, and head SHA.
6. The receiver returns HTTP 202. Total webhook handling is a signature check, two indexed writes, and no third-party calls.
7. A worker atomically claims the job under a lease and heartbeats while it works; if the worker dies, the lease expires and another worker reclaims the job.
8. The worker fetches the diff through the GitHub client using the repository owner's decrypted token, parses it into per-file hunks, and drops binary files, lockfiles, minified assets, and generated artifacts.
9. The repository's `.reviewrules` file, if present, is fetched, Zod-validated, and applied (path filters, severity floor, focus areas, custom instructions).
10. The normalised filtered diff plus the effective rules version is hashed with SHA-256 and looked up in `diffCache`. On a hit, the stored validated findings are reused and no LLM call is made.
11. On a miss, the LLM adapter sends the structured review request to the configured provider (Gemini, Anthropic, or OpenAI) and the response is validated against the findings schema with Zod; malformed output triggers a bounded repair retry, then a recorded failure rather than garbage comments.
12. Findings are persisted as one `reviewRuns` document (summary, changelog, severity counts, cache/provider metadata, timings) with child `reviewComments` documents anchored to file and line, and the validated result is written to `diffCache`.
13. The worker posts the summary comment, inline comments, and changelog to the pull request through the GitHub client, using idempotency markers so a retried job updates rather than duplicates its earlier post.
14. The job is marked complete; transient failures retry with backoff up to a bounded attempt count, after which the job lands in a terminal failed state visible in the dashboard. The dashboard picks up the new run through TanStack Query invalidation and refetch.

**OAuth flow (sign-in → connected repository).**

1. The user clicks "Sign in with GitHub" in the SPA, which navigates to the server's OAuth start endpoint under `/api/v1`.
2. The server redirects to GitHub's authorisation page using `GITHUB_CLIENT_ID` with the minimal scopes needed to list repositories, read diffs, register webhooks, and post review comments, plus an unguessable state value bound to the initiating browser session.
3. GitHub redirects back to the server callback with a short-lived code and the state value; the server verifies state before proceeding, defeating login CSRF.
4. The server exchanges the code for an access token using `GITHUB_CLIENT_SECRET` — server-side only — and fetches the GitHub profile.
5. The user is upserted into `users`; the GitHub access token is encrypted at rest with `TOKEN_ENCRYPTION_KEY` and never stored or logged in plaintext.
6. The server issues its own JWT signed with `JWT_SECRET` as an HttpOnly, SameSite cookie and redirects the browser to `CLIENT_URL`. The SPA holds no token in JavaScript-readable storage.
7. Authenticated API calls present the cookie automatically; middleware verifies the JWT, loads the user, and scopes every query to that user's repositories and runs.
8. When the user enables a repository, the server registers a webhook on it pointing at the receiver with `GITHUB_WEBHOOK_SECRET`, stores the webhook ID on the `repositories` record, and the repository begins producing review jobs. Disabling removes the GitHub webhook and stops enqueueing.

**Demo flow (no account → seeded dashboard).**

1. A visitor clicks "View live demo" on the landing page; the SPA requests a demo session from the API.
2. The server issues a short-lived, read-only demo token scoped to the seeded demo user and sets it through the same cookie mechanism, so demo and real sessions share one auth path with different authorisation.
3. The seeder has previously populated demo repositories, review runs, severity-varied comments, diffs with annotations, and analytics history, so every dashboard surface — repository list, severity-filtered history, annotated diff viewer, Recharts analytics — renders meaningful data immediately.
4. Demo-scoped requests are authorised read-only: mutations, repository connection, and any GitHub or LLM side effect are rejected by middleware, and ownership scoping guarantees demo queries can never reach a real user's documents.
5. Exiting demo clears the cookie and returns the visitor to the landing page; the seeded data itself is immutable from the demo session and can be reset by re-running the seeder.

### 1.4 Cross-Cutting Rules

Validation is Zod everywhere: environment variables are parsed and validated at boot (fail fast, never boot half-configured), request bodies and query strings are validated in middleware before controllers run, webhook payloads and LLM output are validated before use, and `.reviewrules` is validated before it influences a prompt. TypeScript strict mode is non-negotiable on both halves, and shared contract types keep the client's expectations and the server's responses in lockstep. Secrets exist only in server environment variables; the client build contains nothing sensitive. All scripts are Windows-safe — cross-platform path handling, no Unix-only shell assumptions, environment variables set through cross-platform tooling — because development happens on Windows while deployment targets Linux hosts. Health and readiness endpoints support the deployment platform's probes, and rollback is a redeploy of the previous build on each half independently, since the versioned `/api/v1` contract tolerates either half rolling back alone within a release.

| Environment variable | Consumed by | Purpose |
|---|---|---|
| `MONGODB_URI` | Server, worker, seeder | MongoDB Atlas connection string |
| `JWT_SECRET` | Server | Signing session and demo JWTs |
| `TOKEN_ENCRYPTION_KEY` | Server, worker | Encrypting stored GitHub access tokens at rest |
| `GITHUB_CLIENT_ID` | Server | GitHub OAuth application identity |
| `GITHUB_CLIENT_SECRET` | Server | GitHub OAuth code exchange |
| `GITHUB_WEBHOOK_SECRET` | Server | Verifying webhook delivery signatures |
| `LLM_PROVIDER` | Worker | Selecting the Gemini, Anthropic, or OpenAI adapter |
| `LLM_API_KEY` | Worker | Authenticating to the selected LLM provider |
| `LLM_MODEL` | Worker | Model identifier for the selected provider |
| `CLIENT_URL` | Server | Post-OAuth redirect target and CORS origin |
| `PORT` | Server | HTTP listen port assigned by the host |
| `NODE_ENV` | Server, worker, client build | Environment selection and production hardening |

## 2. Monorepo Folder Structure

The repository is a single monorepo with two application packages, `client/` and `server/`, plus root-level workspace configuration, documentation, and CI. A workspace-aware package manager links the packages so one install at the root provisions both, shared tooling versions stay consistent, and root scripts orchestrate development, typechecking, linting, testing, and building across both halves. Every root script is Windows-safe: it delegates to package scripts and cross-platform tooling rather than Unix shell idioms, so the same commands run identically on a Windows development machine and on Linux CI and deployment hosts. Architectural decisions live beside the code in `docs/adr/` with an index README and a blank template, following the ECC architecture-decision-records convention; each significant choice (queue implementation, LLM adapter boundary, cookie session, split deployment) gets a numbered ADR with context, alternatives considered, and consequences.

On the client, the layout follows ECC frontend-patterns conventions: composition over inheritance, compound components for multi-part UI (tabs, cards, filter bars), server state owned exclusively by TanStack Query hooks rather than component state, forms validated with Zod, and route-level code splitting so the dashboard's heavier surfaces (diff viewer, analytics) load on demand. Components are grouped by feature first and shared primitives second; shadcn/ui components live in their own folder as owned source, not as an opaque dependency. On the server, the layout enforces the routes → controllers → services → models layering physically: a file's folder declares its layer, imports flow in one direction, and the worker, queue, and LLM adapter sit alongside the HTTP stack as peers that share services and models but never controllers or routes.

```text
github-pr-reviewer-bot/
├── package.json                  # Root workspace manifest; orchestration scripts (Windows-safe)
├── pnpm-workspace.yaml           # Workspace package declaration (client + server)
├── tsconfig.base.json            # Shared strict TypeScript compiler options both packages extend
├── .gitignore                    # Dependencies, build output, local env files, coverage
├── .env.example                  # Documented template of every server env var (no real values)
├── .editorconfig                 # Cross-editor whitespace and line-ending rules
├── README.md                     # Product overview, local setup, deployment summary
├── docs/
│   ├── architecture.md           # This blueprint, kept current as the system evolves
│   └── adr/
│       ├── README.md             # ADR index: numbered table of decisions and statuses
│       ├── template.md           # Blank Nygard-format ADR template for manual use
│       ├── 0001-mongo-backed-job-queue.md        # Queue choice + BullMQ swap path
│       ├── 0002-llm-adapter-boundary.md          # Provider-neutral structured contract
│       ├── 0003-jwt-httponly-cookie-session.md   # Session storage decision
│       ├── 0004-split-deployment.md              # Client/server host separation
│       └── 0005-diff-cache-keying.md             # SHA-256 cache key composition
├── .github/
│   └── workflows/
│       ├── ci.yml                # Install, typecheck, lint, test, build both packages
│       ├── deploy-client.yml     # Client build + deploy to Vercel/Netlify on merge
│       └── deploy-server.yml     # Server build + deploy to Render/Railway/Fly.io on merge
├── client/
│   ├── package.json              # Client dependencies and scripts (dev, build, preview, test)
│   ├── vite.config.ts            # Vite build, dev proxy to /api/v1, code-split settings
│   ├── tsconfig.json             # Client strict TS config extending the base
│   ├── tailwind.config.ts        # Tailwind theme tokens mapped to shadcn/ui variables
│   ├── postcss.config.js         # PostCSS pipeline for Tailwind
│   ├── components.json           # shadcn/ui generator configuration
│   ├── index.html                # SPA entry document
│   └── src/
│       ├── main.tsx              # App bootstrap: router, query client, theme providers
│       ├── App.tsx               # Route table and top-level layout composition
│       ├── index.css             # Tailwind directives and design-token CSS variables
│       ├── routes/               # Route-level pages, lazy-loaded per route
│       │   ├── LandingPage.tsx           # Marketing entry + demo entry point
│       │   ├── DashboardPage.tsx         # Overview: recent runs, severity summary
│       │   ├── RepositoriesPage.tsx      # Repository management (connect/enable/disable)
│       │   ├── ReviewHistoryPage.tsx     # Run history with severity filtering
│       │   ├── ReviewDetailPage.tsx      # Single run: summary, changelog, findings
│       │   ├── DiffViewerPage.tsx        # Annotated diff with inline comment markers
│       │   └── AnalyticsPage.tsx         # Recharts dashboards (volume, severity, latency)
│       ├── components/
│       │   ├── ui/               # shadcn/ui primitives (owned source, theme-aware)
│       │   ├── layout/           # App shell, sidebar, header, demo-mode banner
│       │   ├── repositories/     # Repository cards, connect flow, enable toggles
│       │   ├── reviews/          # Run list, severity filter bar, finding cards
│       │   ├── diff/             # Diff viewer, hunk renderer, annotation gutter
│       │   └── analytics/        # Chart wrappers and stat tiles
│       ├── hooks/                # TanStack Query hooks per resource + UI hooks
│       │   ├── useRepositories.ts        # Repository queries and mutations
│       │   ├── useReviewRuns.ts          # History/detail queries, severity filter params
│       │   ├── useAnalytics.ts           # Aggregated analytics queries
│       │   └── useSession.ts             # Current user / demo session state
│       ├── lib/
│       │   ├── api-client.ts     # Typed fetch wrapper for /api/v1 (cookie credentials)
│       │   ├── query-keys.ts     # Central TanStack Query key factory
│       │   ├── severity.ts       # Severity ordering, labels, and colour mapping
│       │   └── utils.ts          # Class-name merging and small shared helpers
│       ├── types/                # Client-side contract types mirroring API responses
│       └── test/                 # Client test setup and component tests
└── server/
    ├── package.json              # Server dependencies and scripts (dev, build, start, worker, seed)
    ├── tsconfig.json             # Server strict TS config extending the base
    ├── .env.example              # Server env template (canonical variable names)
    └── src/
        ├── index.ts              # Process entry: validate env, connect DB, start HTTP + worker
        ├── app.ts                # Express app assembly: middleware chain + route mounting
        ├── config/
        │   ├── env.ts            # Zod-validated environment parsing (fail fast at boot)
        │   ├── database.ts       # Mongoose connection lifecycle for MongoDB Atlas
        │   └── logger.ts         # Structured logging configuration
        ├── middleware/
        │   ├── auth.ts           # JWT cookie verification; demo-token read-only guard
        │   ├── validate.ts       # Zod request validation (body, query, params)
        │   ├── error-handler.ts  # Central error mapping to consistent API responses
        │   ├── rate-limit.ts     # Per-IP/per-user throttling on API and auth routes
        │   └── raw-body.ts       # Raw body capture for webhook signature verification
        ├── routes/
        │   ├── index.ts          # Mounts all routers under /api/v1
        │   ├── auth.routes.ts            # OAuth start/callback, session, demo, logout
        │   ├── repositories.routes.ts    # Repository list/connect/enable/disable
        │   ├── reviews.routes.ts         # Review history, detail, diff annotations
        │   ├── analytics.routes.ts       # Aggregated analytics reads
        │   ├── webhooks.routes.ts        # GitHub webhook receiver endpoint
        │   └── health.routes.ts          # Liveness and readiness probes
        ├── controllers/
        │   ├── auth.controller.ts        # OAuth flow and session responses
        │   ├── repositories.controller.ts# Repository request/response shaping
        │   ├── reviews.controller.ts     # History/detail response shaping
        │   ├── analytics.controller.ts   # Analytics response shaping
        │   └── webhooks.controller.ts    # Verify → dedupe → enqueue → 202
        ├── services/
        │   ├── auth.service.ts           # User upsert, JWT issue/verify, demo sessions
        │   ├── github.service.ts         # GitHub client: OAuth, repos, diffs, comments
        │   ├── repositories.service.ts   # Connect/enable logic + webhook registration
        │   ├── reviews.service.ts        # History/detail/analytics query logic
        │   ├── review-engine.service.ts  # Pipeline orchestration for one review job
        │   ├── diff.service.ts           # Diff parsing, filtering, line mapping, hashing
        │   ├── review-rules.service.ts   # .reviewrules fetch, validation, application
        │   ├── queue.service.ts          # Queue interface + Mongo-backed implementation
        │   └── llm/
        │       ├── llm-adapter.ts        # Provider-neutral structured review contract
        │       ├── gemini.adapter.ts     # Gemini implementation of the contract
        │       ├── anthropic.adapter.ts  # Anthropic implementation of the contract
        │       └── openai.adapter.ts     # OpenAI implementation of the contract
        ├── workers/
        │   ├── review.worker.ts          # Claim loop: lease, heartbeat, retry, dead-letter
        │   └── worker-entry.ts           # Standalone worker process entry (split scaling)
        ├── models/
        │   ├── user.model.ts             # users collection
        │   ├── repository.model.ts       # repositories collection
        │   ├── review-job.model.ts       # reviewJobs collection (queue payload + lease)
        │   ├── review-run.model.ts       # reviewRuns collection (summary + changelog)
        │   ├── review-comment.model.ts   # reviewComments collection (file/line findings)
        │   ├── diff-cache.model.ts       # diffCache collection (SHA-256 keyed results)
        │   └── webhook-delivery.model.ts # webhookDeliveries collection (dedupe record)
        ├── validators/
        │   ├── env.validator.ts          # Environment schema
        │   ├── auth.validator.ts         # OAuth/demo request schemas
        │   ├── repositories.validator.ts # Repository mutation schemas
        │   ├── reviews.validator.ts      # History filter/pagination schemas
        │   ├── webhook.validator.ts      # GitHub payload schemas per event type
        │   ├── review-rules.validator.ts # .reviewrules file schema
        │   └── llm-output.validator.ts   # Structured findings schema (LLM boundary)
        ├── utils/
        │   ├── crypto.ts         # Token encryption/decryption, SHA-256 helpers
        │   ├── errors.ts         # Typed application errors with HTTP mapping
        │   ├── pagination.ts     # Shared list pagination helpers
        │   └── severity.ts       # Severity ranking shared by engine and queries
        ├── scripts/
        │   ├── seed-demo.ts      # Demo dataset seeder (idempotent, resettable)
        │   └── create-indexes.ts  # Explicit index creation for all collections
        └── tests/
            ├── unit/             # Diff filter, rules, crypto, validators, queue logic
            ├── integration/      # API routes + webhook flow against a test database
            └── fixtures/         # Sample diffs, webhook payloads, LLM responses
```

Folder-level rules keep the tree honest as it grows. On the server, routes declare paths and middleware only; controllers translate HTTP to service calls and back; services own business logic and are the only layer allowed to combine models, the GitHub client, the queue, and the LLM adapter; models own persistence shape and indexes. The worker imports services and models but never routes or controllers, which is what allows it to run in-process for small deployments or as a separate `worker-entry` process when scaling. Validators are the single home for Zod schemas so a contract change is made once and reused by middleware, services, and tests. On the client, route pages compose feature components, feature components consume query hooks, and only `lib/api-client.ts` knows the `/api/v1` base path and credential behaviour — no component builds URLs or handles cookies itself. Tests mirror the layers they cover, and fixtures hold realistic diffs and payloads so the diff filter and webhook handling are exercised against production-shaped data.

---

## 3. Database Schema Design

### 3.1 Conventions and global rules

| Concern | Decision |
|---|---|
| Database | MongoDB Atlas; Mongoose in strict mode (unknown fields rejected at the model layer, not silently stored) |
| Collections (canonical, exact) | `users`, `repositories`, `reviewJobs`, `reviewRuns`, `reviewComments`, `diffCache`, `webhookDeliveries` |
| Primary key | `_id` — ObjectId, generated by MongoDB, exposed to the client as a string `id` |
| Timestamps | Every collection carries `createdAt` and `updatedAt` (Mongoose timestamps). Domain times (`startedAt`, `completedAt`, `lastWebhookAt`, …) are separate fields and never overloaded onto `updatedAt` |
| References | Stored as ObjectId fields named `<entity>Id` (e.g. `repositoryId`); Mongoose `ref` points at the target collection. No DB-level foreign keys exist in MongoDB, so referential integrity is enforced in the service layer inside transactions where a multi-document invariant matters |
| Enums | Stored as lowercase strings, validated three times: Zod at the API/webhook/LLM boundary, Mongoose enum validators at write time, and TypeScript string-literal unions at compile time |
| Severity enum (canonical) | `critical` \| `warning` \| `suggestion` |
| Job status enum (canonical) | `queued` \| `running` \| `succeeded` \| `failed` \| `dead` |
| ReviewRun status enum (canonical) | `pending` \| `running` \| `completed` \| `failed` \| `skipped` |
| Demo data flag | `isDemo: boolean`, default `false`, present on every user-visible collection (`users`, `repositories`, `reviewJobs`, `reviewRuns`, `reviewComments`). Demo sessions may only read documents where `isDemo = true`; real sessions never see demo documents. `diffCache` and `webhookDeliveries` are system collections and carry no demo flag (demo runs never write cache entries and never arrive via webhook) |
| Secrets at rest | GitHub access tokens are never stored in plaintext. Only an AES-256-GCM envelope (ciphertext + IV + auth tag + key version) is persisted, encrypted with `TOKEN_ENCRYPTION_KEY`. The field is `select: false` in Mongoose so it cannot leak through a default query or a careless serialisation |
| Soft vs hard delete | Disconnecting a repository is a soft state change (`isConnected = false`, `disconnectedAt` set); historical `reviewRuns`/`reviewComments` are retained for analytics. Users are hard-deleted only on explicit account deletion, cascading in the service layer |
| Validation of environment | `MONGODB_URI`, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `CLIENT_URL`, `PORT`, `NODE_ENV` are parsed once at boot with Zod; the process refuses to start on any missing or malformed value |

### 3.2 Entity-relationship summary

```mermaid
erDiagram
    users ||--o{ repositories : "owns"
    users ||--o{ reviewJobs : "ownerId (denormalised)"
    users ||--o{ reviewRuns : "ownerId (denormalised)"
    repositories ||--o{ reviewJobs : "queued for"
    repositories ||--o{ reviewRuns : "reviewed in"
    repositories ||--o{ webhookDeliveries : "deliveries for (nullable)"
    reviewJobs ||--o| reviewRuns : "produces at most one"
    reviewRuns ||--o{ reviewComments : "contains"
    webhookDeliveries ||--o| reviewJobs : "enqueues at most one"
    diffCache }o--o{ reviewRuns : "keyed by diff hash, no FK"
```

| Relationship | Cardinality | Notes |
|---|---|---|
| User → Repository | 1 : many | A repository document belongs to exactly one connecting user. The same GitHub repo connected by two users is two documents (per-user webhook, rules and token scope differ) |
| Repository → ReviewJob | 1 : many | One job per accepted trigger (webhook event or manual re-review), subject to the dedupe key in §3.5 |
| ReviewJob → ReviewRun | 1 : 0..1 | The run document is created when a worker first claims the job. A job that dies before claiming has no run; retries of the same job update the same run |
| ReviewRun → ReviewComment | 1 : many | Comments are separate documents, not an embedded array: a run can produce hundreds of findings and comments are filtered/paginated independently by severity and file |
| WebhookDelivery → ReviewJob | 1 : 0..1 | Ignored events (ping, unsupported action, reviews disabled) record a delivery with no job |
| DiffCache ↔ ReviewRun | many : many, implicit | Linked only by the SHA-256 `cacheKey` computed from diff + provider + model + prompt version; no stored reference in either direction |

### 3.3 `users` — User

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `githubId` | number | yes | — | Numeric GitHub account id; stable identity key (logins can be renamed, ids cannot) |
| `githubLogin` | string | yes | — | Current GitHub username; refreshed on each login |
| `displayName` | string | no | null | GitHub profile name; may be absent on GitHub |
| `email` | string | no | null | Primary verified email if the OAuth scope returns one; lowercased, trimmed |
| `avatarUrl` | string (URL) | no | null | GitHub avatar URL |
| `githubAccessToken` | subdocument | yes (real users) | — | AES-256-GCM envelope, see sub-table below; `select: false` |
| `githubScopes` | string[] | yes | `[]` | OAuth scopes actually granted, recorded for capability checks and re-consent prompts |
| `role` | enum `user` \| `demo` | yes | `user` | `demo` exists for exactly one seeded demo account; demo access is normally via the read-only demo token, not a login |
| `isDemo` | boolean | yes | `false` | `true` only for the seeded demo user |
| `lastLoginAt` | Date | no | null | Set on every successful OAuth callback |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Subdocument `githubAccessToken` (no separate `_id`):

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `ciphertext` | string (base64) | yes | — | AES-256-GCM ciphertext of the GitHub OAuth access token |
| `iv` | string (base64) | yes | — | 12-byte random IV, unique per encryption |
| `authTag` | string (base64) | yes | — | GCM authentication tag; decryption failure = tamper or wrong key, treated as "reconnect GitHub" |
| `keyVersion` | number | yes | `1` | Allows rotating `TOKEN_ENCRYPTION_KEY` without a flag day: decrypt with the recorded version, re-encrypt on next use |

Indexes — `users`:

| Index | Type | Rationale |
|---|---|---|
| `{ githubId: 1 }` | unique | One account per GitHub identity; OAuth callback upserts on this key, so the unique index is the race guard for concurrent first logins |
| `{ email: 1 }` | sparse, non-unique | Lookup/support queries only; sparse because email may be null, non-unique because GitHub emails are not an identity key here |

### 3.4 `repositories` — Repository

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `ownerId` | ObjectId → `users` | yes | — | The user who connected this repo; every authorisation check starts here |
| `githubRepoId` | number | yes | — | Numeric GitHub repository id; stable across renames/transfers |
| `ownerLogin` | string | yes | — | GitHub owner (user or org) login, denormalised for display and API calls |
| `name` | string | yes | — | Repository name without owner |
| `fullName` | string | yes | — | `ownerLogin/name`, denormalised; refreshed on sync, used in webhook matching fallback and UI |
| `isPrivate` | boolean | yes | `false` | Mirrors GitHub visibility at last sync |
| `defaultBranch` | string | yes | `main` | From GitHub at connect/sync |
| `htmlUrl` | string (URL) | yes | — | Canonical GitHub URL for deep links |
| `isConnected` | boolean | yes | `true` | `false` after disconnect; document and history retained |
| `reviewEnabled` | boolean | yes | `true` | User toggle: webhook events for a disabled repo are recorded but not queued |
| `webhookId` | number | no | null | GitHub webhook id created at connect time; null if creation failed or after disconnect |
| `webhookStatus` | enum `unknown` \| `active` \| `missing` \| `error` | yes | `unknown` | Last known webhook health; drives the webhook-health endpoint |
| `lastWebhookAt` | Date | no | null | Set on every verified delivery for this repo; staleness signal for health checks |
| `lastSyncedAt` | Date | no | null | Last successful metadata sync from the GitHub API |
| `disconnectedAt` | Date | no | null | Set on disconnect, cleared on reconnect |
| `rules` | subdocument | yes | see below | Per-repo review configuration, embedded because it is always read/written with the repo and never queried across repos |
| `stats` | subdocument | yes | zeros | Denormalised counters, see below |
| `isDemo` | boolean | yes | `false` | Demo seed flag |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Subdocument `rules` (no separate `_id`):

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `autoReview` | boolean | yes | `true` | Review automatically on PR open/update; if `false`, only manual re-review triggers run |
| `postSummaryComment` | boolean | yes | `true` | Post the run summary as a PR comment on GitHub |
| `postInlineComments` | boolean | yes | `true` | Post findings as inline review comments on GitHub |
| `enabledSeverities` | enum[] of `critical` \| `warning` \| `suggestion` | yes | all three | Findings below the enabled set are dropped before persistence |
| `ignorePaths` | string[] (glob) | yes | `[]` | Path globs excluded from the diff before it reaches the LLM (lockfiles, generated code); capped length, each entry length-capped, validated by Zod |
| `maxFilesPerReview` | number | yes | `50` | Hard cap on files sent to the LLM; excess files are listed as skipped in the run summary. Bounded 1–200 |
| `customInstructions` | string | no | null | Free-text reviewer guidance appended to the prompt; length-capped (e.g. 2,000 chars), treated as untrusted prompt input |

Subdocument `stats` (no separate `_id`): `totalRuns` (number, default 0), `completedRuns` (number, default 0), `totalComments` (number, default 0), `criticalCount` (number, default 0), `lastRunAt` (Date, null). Incremented atomically (`$inc`) when a run completes; rebuildable from `reviewRuns`/`reviewComments` if drift is ever suspected.

Indexes — `repositories`:

| Index | Type | Rationale |
|---|---|---|
| `{ ownerId: 1, githubRepoId: 1 }` | unique | A user connects a given GitHub repo at most once; connect is an idempotent upsert on this key |
| `{ ownerId: 1, isConnected: 1, updatedAt: -1 }` | compound | The repository list query: my repos, connected first/filtered, most recently touched first |
| `{ githubRepoId: 1, isConnected: 1 }` | compound | Webhook path: resolve an incoming delivery's GitHub repo id to connected repository documents without scanning |
| `{ isDemo: 1 }` | single | Demo list queries filter on this alone; cheap isolation of seed data |

### 3.5 `reviewJobs` — ReviewJob (Mongo-backed queue)

The queue is a collection, not an external broker. Workers claim work with a single atomic `findOneAndUpdate` (filter on claimable status + due `availableAt` + expired-or-absent lock, update sets `status = running`, `lockedBy`, `lockedAt`, `lockExpiresAt`, increments `attempts`), so two workers can never claim the same job. A crashed worker's job becomes claimable again when `lockExpiresAt` passes. Failures reschedule with exponential backoff via `availableAt`; exhausting `maxAttempts` moves the job to `dead` for manual inspection instead of retrying forever.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `repositoryId` | ObjectId → `repositories` | yes | — | Repo the PR belongs to |
| `ownerId` | ObjectId → `users` | yes | — | Denormalised from the repository so worker/authorisation queries never join |
| `reviewRunId` | ObjectId → `reviewRuns` | no | null | Set when the run is created on first claim; retries reuse it |
| `prNumber` | number | yes | — | Pull request number within the repo |
| `prTitle` | string | no | null | Denormalised snapshot for queue/admin views; authoritative title lives on the run |
| `headSha` | string | yes | — | Commit SHA to review; a new push is a new job, never a mutation of this one |
| `baseSha` | string | no | null | Merge-base SHA if known at enqueue time |
| `trigger` | enum `webhook` \| `manual` | yes | — | Origin of the job |
| `prAction` | enum `opened` \| `synchronize` \| `reopened` \| `manual` | yes | — | Webhook action, or `manual` for re-review triggers |
| `status` | enum `queued` \| `running` \| `succeeded` \| `failed` \| `dead` | yes | `queued` | `failed` = last attempt failed, retry scheduled; `dead` = attempts exhausted, terminal |
| `priority` | number | yes | `0` | Higher claims first; manual triggers get a small boost over webhook jobs |
| `attempts` | number | yes | `0` | Incremented atomically at claim time, not at failure time (a crash mid-run still counts) |
| `maxAttempts` | number | yes | `3` | After this many claims the job goes `dead` |
| `availableAt` | Date | yes | now | Earliest claim time; backoff is implemented by pushing this forward |
| `lockedBy` | string | no | null | Worker instance id holding the claim |
| `lockedAt` | Date | no | null | Claim time |
| `lockExpiresAt` | Date | no | null | Claim expiry (e.g. claim time + 5 min, extended by heartbeat on long reviews); an expired lock makes a `running` job claimable again |
| `dedupeKey` | string | yes | — | SHA-256 of `repositoryId + prNumber + headSha + trigger-class`; collapses duplicate webhook deliveries for the same commit into one job |
| `lastError` | subdocument | no | null | `{ code: string, message: string, at: Date }` from the most recent failed attempt; message is sanitised, never a raw stack or provider payload |
| `completedAt` | Date | no | null | Set on `succeeded` or `dead` |
| `isDemo` | boolean | yes | `false` | Demo seed flag; demo jobs are pre-completed fixtures, never claimed by workers |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Indexes — `reviewJobs`:

| Index | Type | Rationale |
|---|---|---|
| `{ status: 1, availableAt: 1, priority: -1, createdAt: 1 }` | compound | The worker claim query: claimable statuses, due now, highest priority, oldest first. This is the hottest query in the system and must be a pure index scan |
| `{ status: 1, lockExpiresAt: 1 }` | compound | Reclaim sweep: `running` jobs whose lock has expired (crashed workers) |
| `{ dedupeKey: 1 }` | unique, partial on `status` in (`queued`, `running`, `failed`) | Prevents two live jobs for the same commit while still allowing a fresh manual re-review after a previous job succeeded or died. Partial-unique is the key detail: a plain unique index would block legitimate re-reviews forever |
| `{ repositoryId: 1, prNumber: 1, createdAt: -1 }` | compound | "Jobs for this PR" history and the manual re-review conflict check |
| `{ ownerId: 1, status: 1, createdAt: -1 }` | compound | Per-user queue visibility / analytics without a join |

### 3.6 `reviewRuns` — ReviewRun

One run = one reviewed state of one PR (one `headSha`). The run is the unit the UI lists, the analytics aggregate, and the GitHub summary comment describes.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `repositoryId` | ObjectId → `repositories` | yes | — | |
| `ownerId` | ObjectId → `users` | yes | — | Denormalised for authorisation and analytics |
| `jobId` | ObjectId → `reviewJobs` | yes | — | The job that produced this run (demo fixtures reference their seeded job) |
| `prNumber` | number | yes | — | |
| `prTitle` | string | yes | — | Snapshot at review time; PRs get retitled, history should not |
| `prAuthorLogin` | string | yes | — | GitHub login of the PR author |
| `prUrl` | string (URL) | yes | — | Deep link to the PR |
| `baseRef` | string | yes | — | Target branch name |
| `headRef` | string | yes | — | Source branch name |
| `headSha` | string | yes | — | Reviewed commit |
| `trigger` | enum `webhook` \| `manual` | yes | — | Mirrors the job trigger for display/filtering |
| `status` | enum `pending` \| `running` \| `completed` \| `failed` \| `skipped` | yes | `pending` | `skipped` = deliberately not reviewed (reviews disabled, empty diff after ignore rules, draft PR); distinct from `failed` so analytics don't count policy skips as errors |
| `skipReason` | string | no | null | Machine-readable reason when `status = skipped` (e.g. `reviews_disabled`, `empty_diff`, `draft_pr`) |
| `summary` | string (Markdown) | no | null | LLM-generated review summary, Zod-validated before persistence; null until completion |
| `changelog` | string (Markdown) | no | null | LLM-generated changelog entry for this PR, served by the changelog endpoint; null until completion |
| `riskScore` | number 0–100 | no | null | LLM-assessed merge risk, clamped and validated; null until completion |
| `counts` | subdocument | yes | zeros | `{ critical, warning, suggestion, total }` — denormalised from `reviewComments` at completion so list/analytics queries never aggregate the comments collection |
| `filesReviewed` | number | yes | `0` | Files actually sent to the LLM after ignore rules and the `maxFilesPerReview` cap |
| `filesSkipped` | number | yes | `0` | Files excluded by ignore globs or the cap |
| `additions` / `deletions` | number | yes | `0` | Diff size snapshot from GitHub |
| `llmProvider` | enum `gemini` \| `anthropic` \| `openai` | no | null | Provider that produced the result (from `LLM_PROVIDER` at run time; recorded because config can change between runs) |
| `llmModel` | string | no | null | Model identifier actually used (`LLM_MODEL` at run time) |
| `promptVersion` | string | no | null | Version of the review prompt template; part of the cache key, recorded for reproducibility |
| `cacheHits` / `cacheMisses` | number | yes | `0` | Per-file diff-cache outcomes for this run; proves cache effectiveness in analytics |
| `tokenUsage` | subdocument | no | null | `{ promptTokens, completionTokens, totalTokens }` as reported by the provider; null on full cache hit or provider without usage data |
| `githubReviewId` | number | no | null | Id of the review/summary posted back to GitHub; null if posting disabled or failed (posting failure does not fail the run) |
| `error` | subdocument | no | null | `{ code, message }` sanitised, set when `status = failed` |
| `startedAt` | Date | no | null | First claim time |
| `completedAt` | Date | no | null | Terminal-state time (`completed`/`failed`/`skipped`) |
| `durationMs` | number | no | null | `completedAt − startedAt`, stored for analytics percentiles without date math in aggregation |
| `isDemo` | boolean | yes | `false` | Demo seed flag |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Indexes — `reviewRuns`:

| Index | Type | Rationale |
|---|---|---|
| `{ ownerId: 1, createdAt: -1 }` | compound | The main reviews list: my runs, newest first |
| `{ repositoryId: 1, prNumber: 1, createdAt: -1 }` | compound | Run history for one PR (re-review lineage) |
| `{ ownerId: 1, status: 1, createdAt: -1 }` | compound | Status-filtered list and analytics breakdowns |
| `{ repositoryId: 1, status: 1, completedAt: -1 }` | compound | Per-repo analytics over completed runs in a time window |
| `{ jobId: 1 }` | unique | Enforces the 1 job : ≤1 run invariant at the database level; retry logic upserts on this key |
| `{ isDemo: 1, createdAt: -1 }` | compound | Demo reviews list, isolated from real data |

### 3.7 `reviewComments` — ReviewComment

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `reviewRunId` | ObjectId → `reviewRuns` | yes | — | Parent run |
| `repositoryId` | ObjectId → `repositories` | yes | — | Denormalised: severity analytics per repo without joining through runs |
| `ownerId` | ObjectId → `users` | yes | — | Denormalised: authorisation and per-user analytics without a join |
| `filePath` | string | yes | — | Repo-relative path the finding anchors to |
| `line` | number | yes | — | Line number in the new version of the file (or old version when `side = LEFT`); validated against the diff hunks before persistence — findings pointing outside the diff are dropped, not stored |
| `startLine` | number | no | null | First line for multi-line findings; null for single-line |
| `side` | enum `LEFT` \| `RIGHT` | yes | `RIGHT` | GitHub review-comment side semantics |
| `severity` | enum `critical` \| `warning` \| `suggestion` | yes | — | Canonical severity; drives UI colour, filtering and `counts` |
| `category` | enum `bug` \| `security` \| `performance` \| `correctness` \| `style` \| `maintainability` \| `testing` \| `documentation` | yes | — | Finding class, Zod-validated from LLM output; unknown categories from the model are rejected, not coerced |
| `title` | string | yes | — | One-line finding headline, length-capped |
| `body` | string (Markdown) | yes | — | Explanation and rationale, length-capped |
| `suggestion` | string | no | null | Optional replacement code snippet for the anchored lines (rendered as a GitHub suggestion block when posted); stored as plain text |
| `confidence` | number 0–1 | no | null | Model-reported confidence if provided; used only for display ordering, never as a correctness claim |
| `githubCommentId` | number | no | null | Id after posting to GitHub; null if inline posting disabled or failed |
| `isPosted` | boolean | yes | `false` | Whether this finding exists on the GitHub PR |
| `isDemo` | boolean | yes | `false` | Demo seed flag, copied from the parent run |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Indexes — `reviewComments`:

| Index | Type | Rationale |
|---|---|---|
| `{ reviewRunId: 1, severity: 1, filePath: 1, line: 1 }` | compound | The run-detail comments query: one run, grouped/filtered by severity, ordered by file then line — exactly how the UI renders |
| `{ ownerId: 1, severity: 1, createdAt: -1 }` | compound | Cross-repo severity analytics and "recent critical findings" |
| `{ repositoryId: 1, severity: 1, createdAt: -1 }` | compound | Per-repo severity trend in analytics |
| `{ reviewRunId: 1, githubCommentId: 1 }` | compound, sparse | Reconciliation with GitHub state; sparse because unposted comments have no id |

### 3.8 `diffCache` — DiffCache

Caches LLM results per file-diff so re-reviews of unchanged files (the common case on every `synchronize` push) cost no tokens. The cache key is the SHA-256 hex digest of: normalised file diff text + `llmProvider` + `llmModel` + `promptVersion` + the repo's effective rules fingerprint (enabled severities + custom instructions). Changing provider, model, prompt or rules therefore misses the cache naturally instead of serving stale-style results.

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `cacheKey` | string (64-char hex) | yes | — | SHA-256 as described above; the only lookup key |
| `diffHash` | string (64-char hex) | yes | — | SHA-256 of the normalised diff alone; lets operators see how many provider/model variants exist per diff |
| `filePath` | string | no | null | Representative path for debugging; not part of identity (same diff in two repos shares an entry) |
| `llmProvider` | enum `gemini` \| `anthropic` \| `openai` | yes | — | Part of key material, stored for inspection |
| `llmModel` | string | yes | — | Part of key material |
| `promptVersion` | string | yes | — | Part of key material |
| `result` | subdocument | yes | — | Zod-validated LLM output for this file: `{ findings: [ { line, startLine, side, severity, category, title, body, suggestion, confidence } ] }`. Stored only after validation — an invalid model response is never cached |
| `hitCount` | number | yes | `0` | Incremented atomically on each hit |
| `lastHitAt` | Date | no | null | Last reuse time |
| `expiresAt` | Date | yes | now + 30 days | TTL anchor; refreshed on hit so hot entries survive |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Indexes — `diffCache`:

| Index | Type | Rationale |
|---|---|---|
| `{ cacheKey: 1 }` | unique | The lookup; uniqueness also makes concurrent writes for the same diff converge via upsert instead of duplicating |
| `{ expiresAt: 1 }` | TTL (`expireAfterSeconds: 0`) | MongoDB reaps stale entries automatically; the cache is self-cleaning with no cron job |
| `{ diffHash: 1 }` | single | Operator/debugging queries across provider variants |

### 3.9 `webhookDeliveries` — WebhookDelivery

An append-only audit log of every webhook POST that passed signature verification, plus the dedupe record that makes GitHub's at-least-once delivery safe. Deliveries with an invalid signature are rejected with 401 before any document is written (an attacker must not be able to fill the collection).

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `_id` | ObjectId | yes | generated | Primary key |
| `deliveryId` | string (UUID) | yes | — | `X-GitHub-Delivery` header value; GitHub reuses it on redelivery, which is what makes dedupe possible |
| `event` | string | yes | — | `X-GitHub-Event` value (`pull_request`, `ping`, …) |
| `action` | string | no | null | Payload action (`opened`, `synchronize`, …); null for events without one |
| `githubRepoId` | number | no | null | Repository id from the payload; null for payloads without a repository |
| `repositoryId` | ObjectId → `repositories` | no | null | Resolved connected repository; null when the repo is unknown/disconnected (delivery still logged as `ignored`) |
| `prNumber` | number | no | null | From the payload when present |
| `headSha` | string | no | null | PR head SHA from the payload when present |
| `payloadHash` | string (64-char hex) | yes | — | SHA-256 of the raw request body; the body itself is not stored (size, and it can contain diffs) |
| `signatureValid` | boolean | yes | `true` | Always `true` for stored documents by construction; kept explicit so the audit record is self-describing |
| `status` | enum `received` \| `processed` \| `ignored` \| `duplicate` \| `failed` | yes | `received` | `ignored` = valid but not actionable (ping, unsupported action, reviews disabled, unknown repo); `duplicate` = delivery id or dedupe key already seen |
| `ignoreReason` | string | no | null | Machine-readable reason when `status = ignored` |
| `jobId` | ObjectId → `reviewJobs` | no | null | Job enqueued by this delivery, when one was created |
| `error` | subdocument | no | null | `{ code, message }` sanitised, when processing failed after acceptance |
| `receivedAt` | Date | yes | now | Acceptance time |
| `processedAt` | Date | no | null | When the enqueue/ignore decision completed |
| `expiresAt` | Date | yes | now + 30 days | TTL anchor; audit history is useful for weeks, not forever |
| `createdAt` / `updatedAt` | Date | yes | now | Mongoose timestamps |

Indexes — `webhookDeliveries`:

| Index | Type | Rationale |
|---|---|---|
| `{ deliveryId: 1 }` | unique | The dedupe guard: a redelivered webhook hits this index and is answered as a duplicate instead of enqueueing a second job |
| `{ repositoryId: 1, receivedAt: -1 }` | compound | Webhook-health endpoint: recent deliveries for one repo |
| `{ status: 1, receivedAt: -1 }` | compound | Operator view of failed/ignored deliveries |
| `{ expiresAt: 1 }` | TTL (`expireAfterSeconds: 0`) | Self-cleaning audit log; 30 days comfortably exceeds GitHub's redelivery window |

### 3.10 Denormalisation choices (summary)

| Choice | Why | Consistency rule |
|---|---|---|
| `ownerId` copied onto `reviewJobs`, `reviewRuns`, `reviewComments` | Every read is owner-scoped; without the copy, authorisation and analytics need a join on the hot path | Immutable after creation (a repo never changes owner), so no update propagation exists |
| `repositoryId` copied onto `reviewComments` | Per-repo severity analytics without joining through runs | Immutable after creation |
| `counts` embedded on `reviewRuns`; `stats` embedded on `repositories` | List and analytics endpoints read counters constantly and must not aggregate `reviewComments` per request | Written once at run completion in the same transaction as the comment inserts; `stats` updated with atomic `$inc`; both rebuildable from source collections |
| PR title/author/refs snapshotted on `reviewRuns` | History must describe the PR as reviewed, not as later edited | Snapshot is intentionally never refreshed |
| `rules` embedded on `repositories` | Always read/written with the repo, never queried across repos, small and bounded | Single-document update; no cross-document invariant |
| Comments as separate documents, not embedded in the run | Unbounded count, independent filtering/pagination by severity and file, 16 MB document limit | Inserted in one transaction with the run's terminal update |
| Raw webhook payload not stored, only `payloadHash` | Payloads are large, may embed diffs, and GitHub retains the original for redelivery | Hash suffices to prove what was received |

## 4. Express API, Middleware & Webhook Contract

### 4.1 Global contract

| Concern | Decision |
|---|---|
| Base path / versioning | All endpoints under `/api/v1`. Breaking changes ship as `/api/v2`; `/api/v1` behaviour never changes under existing clients |
| Resource naming | Plural, lowercase, kebab-case nouns; verbs only for non-CRUD actions (`/auth/logout`, `/repositories/sync`, `.../re-review`) |
| Request/response format | JSON everywhere except the OAuth redirect endpoints and the webhook (JSON in, JSON out). Success bodies are the resource or `{ data, pagination }` for lists; errors always use the envelope in §4.6 |
| Authentication | JWT in an `HttpOnly`, `SameSite=Lax`, `Secure` (production) cookie, signed with `JWT_SECRET`, short-lived (e.g. 7 days) with no token in any response body. Demo access is a separate read-only demo token in its own cookie, issued by the demo endpoint, carrying a `demo: true` claim and no user id |
| Authorisation | Every query is owner-scoped (`ownerId = caller`) or demo-scoped (`isDemo = true`). A resource belonging to someone else returns 404, not 403, so existence is not leaked |
| Validation | Zod schemas for environment (boot), every request body/query/params, the webhook payload, and every LLM response. Unknown keys are stripped on input and rejected in LLM output. Validation failure = 400 with field-level details |
| Layering | Route → controller (HTTP only) → service (business rules, transactions) → repository/model (Mongoose). Controllers never touch Mongoose; services never touch `req`/`res` |
| Configuration | `PORT`, `NODE_ENV`, `CLIENT_URL` (CORS origin + post-OAuth redirect), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL` — all Zod-validated at boot (§3.1) |

### 4.2 Middleware execution order (exact)

Order is part of the contract. In particular the webhook route must consume the raw body before any JSON parsing, because HMAC verification is computed over the exact bytes GitHub sent; and the error handler must be last so every failure above it is funnelled into the error envelope.

| # | Middleware | Applies to | Purpose / exact behaviour |
|---|---|---|---|
| 1 | `trust proxy` setting | app-wide | Behind the platform proxy (Render/Railway/Vercel-style), so `req.ip` and protocol are the client's, which rate limiting and secure-cookie decisions depend on |
| 2 | `helmet` | app-wide | Security headers (CSP, `X-Content-Type-Options`, frame denial, HSTS in production) on every response including errors |
| 3 | `cors` | app-wide | Single allowed origin `CLIENT_URL`, `credentials: true` (cookie auth), explicit method/header allowlist. No wildcard origin is ever combined with credentials |
| 4 | Request-id + structured logger | app-wide | Assigns/propagates `X-Request-Id`, logs method/path/status/duration; the id is echoed in the error envelope for support correlation. Never logs cookies, tokens or webhook bodies |
| 5 | **Raw-body webhook route** `POST /api/v1/webhooks/github` with a raw-body parser (size-capped, e.g. 1 MB) | webhook only | Mounted **before** `express.json()`. Captures the untouched byte buffer for HMAC-SHA256 verification against `GITHUB_WEBHOOK_SECRET`, then hands off to the webhook controller (§4.5). No cookie auth, no CORS requirement, its own rate limit |
| 6 | `express.json()` | all remaining routes | JSON body parsing with a small size cap (e.g. 100 KB); malformed JSON → 400 via the error handler, never an HTML error page |
| 7 | `cookie-parser` | app-wide | Parses the auth and demo cookies for the guards below |
| 8 | Rate limiting | app-wide, tiered | Global per-IP limit; stricter limits on `/auth/*` and the manual re-review trigger; the webhook route carries its own per-IP limit at step 5. Exceeding a limit → 429 with `Retry-After` |
| 9 | Auth guards (`requireAuth` / `requireDemoOrAuth` / `readOnlyDemo`, §4.3) | per-route | Resolves the caller identity (real user, demo, or neither) and rejects before any handler logic runs |
| 10 | Zod validation (`validateBody` / `validateQuery` / `validateParams`) | per-route | Parses and coerces input into a typed DTO attached to the request; handlers only ever see validated data. Runs after auth so unauthenticated callers learn nothing about schemas |
| 11 | Route handlers (controllers → services) | per-route | Business logic; throws typed application errors, never writes error responses directly |
| 12 | 404 handler | unmatched routes | Any path not matched above returns the error envelope with code `not_found` (JSON, not Express's default HTML) |
| 13 | Central error handler | app-wide, **last** | Maps typed errors to status + envelope (§4.6), logs 5xx with the request id, and never exposes stack traces, Mongoose internals or provider payloads to the client |

### 4.3 Auth guards

| Guard | Passes when | Rejects with | Attaches | Used by |
|---|---|---|---|---|
| `requireAuth` | Valid, unexpired JWT cookie for a real user | 401 `unauthenticated` (missing/invalid/expired token — one code, no oracle about which) | `caller = { kind: "user", userId }` | All mutations, connect/sync/disconnect, rules update, manual re-review, logout |
| `requireDemoOrAuth` | Valid real-user JWT **or** valid read-only demo token | 401 `unauthenticated` when neither is present/valid | `caller = { kind: "user", userId }` or `{ kind: "demo" }`; services branch on `kind` to scope queries to `ownerId` or `isDemo = true` | All read endpoints: repositories list/detail, reviews list/detail/comments/changelog, analytics, `GET /auth/me` |
| `readOnlyDemo` | Caller is a real user, or the method is `GET`/`HEAD` | 403 `demo_read_only` for demo callers attempting any mutation | — (runs after `requireDemoOrAuth`) | Defence-in-depth on every mutating route, so a route accidentally guarded with `requireDemoOrAuth` still cannot be written to by a demo session |

Cookie rules: auth cookie `HttpOnly; SameSite=Lax; Secure` in production, `Path=/api/v1`, cleared on logout with identical attributes. The demo cookie has the same flags and a short expiry (e.g. 24 h). Neither token is ever returned in a response body or accepted via an `Authorization` header, which removes a whole class of token-leakage and CSRF-adjacent mistakes; `SameSite=Lax` plus JSON-only mutations (no form-encoded bodies accepted) covers CSRF for this API shape.

### 4.4 Endpoint catalogue

Request shapes are Zod pseudo-schemas: `field: type (constraints)`. All list endpoints share the pagination/filter conventions in §4.6. `auth` column names the guard from §4.3; `public` means no guard (health, OAuth entry points, webhook — the webhook authenticates by HMAC signature instead).

#### Health and auth

| Method | Path | Auth | Request (Zod pseudo-schema) | Response | Status codes |
|---|---|---|---|---|---|
| GET | `/api/v1/health` | public | — | `{ status: "ok", uptimeSeconds: number, db: "connected" \| "disconnected", version: string }` | 200 healthy; 503 when the DB ping fails (body still JSON, `status: "degraded"`) |
| GET | `/api/v1/auth/github/login` | public | query: `returnTo?: string (relative path only, allowlisted)` | 302 redirect to GitHub OAuth authorise URL (state cookie set for CSRF protection of the flow) | 302; 400 invalid `returnTo` |
| GET | `/api/v1/auth/github/callback` | public | query: `code: string (required)`, `state: string (required, must match state cookie)` | 302 redirect to `CLIENT_URL` (+ `returnTo`); sets the JWT cookie. Side effects: exchange code, upsert `users` on `githubId`, store AES-256-GCM-encrypted token, set `lastLoginAt` | 302 success; 400 missing/mismatched `state` or `code`; 401 GitHub rejected the code; 502 GitHub API failure |
| GET | `/api/v1/auth/me` | `requireDemoOrAuth` | — | Real user: `{ id, githubLogin, displayName, email, avatarUrl, isDemo: false }`. Demo: `{ id: null, githubLogin: "demo", displayName: "Demo", email: null, avatarUrl: null, isDemo: true }` | 200; 401 |
| POST | `/api/v1/auth/logout` | `requireAuth` | body: empty object | `{ ok: true }`; clears the auth cookie | 200; 401 |
| POST | `/api/v1/auth/demo` | public (rate-limited) | body: empty object | `{ ok: true, isDemo: true }`; sets the read-only demo cookie. No user document is created or modified | 200; 429 |

#### Repositories

| Method | Path | Auth | Request (Zod pseudo-schema) | Response | Status codes |
|---|---|---|---|---|---|
| GET | `/api/v1/repositories` | `requireDemoOrAuth` | query: `page, limit` (§4.6), `connected?: boolean`, `search?: string (≤100 chars, matches fullName)` | `{ data: Repository[], pagination }` — Repository = `{ id, githubRepoId, fullName, ownerLogin, name, isPrivate, defaultBranch, htmlUrl, isConnected, reviewEnabled, webhookStatus, lastWebhookAt, lastSyncedAt, rules, stats, isDemo, createdAt, updatedAt }` | 200; 400 invalid query; 401 |
| GET | `/api/v1/repositories/:id` | `requireDemoOrAuth` | params: `id: ObjectId string` | `{ data: Repository }` (shape as above) | 200; 400 malformed id; 401; 404 not found or not owned |
| POST | `/api/v1/repositories/connect` | `requireAuth` + `readOnlyDemo` | body: `githubRepoId: number (positive int)` | `{ data: Repository }`. Side effects: verify access with the caller's decrypted GitHub token, create the GitHub webhook (events: `pull_request`, secret `GITHUB_WEBHOOK_SECRET`), upsert on `{ ownerId, githubRepoId }`, set `isConnected = true` | 201 newly connected; 200 already connected (idempotent reconnect); 400; 401; 403 GitHub token lacks repo access; 404 repo not visible to the token; 502 GitHub API failure |
| POST | `/api/v1/repositories/sync` | `requireAuth` + `readOnlyDemo` | body: empty object | `{ data: { synced: number, added: number, removedAccess: number } }` — refreshes metadata (`fullName`, `isPrivate`, `defaultBranch`) for all connected repos from GitHub and stamps `lastSyncedAt`; repos the token can no longer see are flagged, not deleted | 200; 401; 429 (sync is rate-limited per user); 502 GitHub API failure |
| DELETE | `/api/v1/repositories/:id` | `requireAuth` + `readOnlyDemo` | params: `id: ObjectId string` | `{ ok: true }`. Side effects: delete the GitHub webhook (best-effort), set `isConnected = false`, `disconnectedAt = now`, clear `webhookId`. Run/comment history is retained | 200; 401; 404 |
| PATCH | `/api/v1/repositories/:id` | `requireAuth` + `readOnlyDemo` | params: `id: ObjectId string`; body (all optional, at least one required): `reviewEnabled?: boolean`, `rules?: { autoReview?: boolean, postSummaryComment?: boolean, postInlineComments?: boolean, enabledSeverities?: severity[] (non-empty, unique), ignorePaths?: string[] (≤50 entries, each ≤200 chars), maxFilesPerReview?: number (int 1–200), customInstructions?: string \| null (≤2000 chars) }` | `{ data: Repository }` with the merged rules | 200; 400 validation (including empty body); 401; 404 |
| GET | `/api/v1/repositories/:id/webhook-health` | `requireDemoOrAuth` | params: `id: ObjectId string` | `{ data: { webhookStatus, webhookId, lastWebhookAt, recentDeliveries: [ { deliveryId, event, action, status, receivedAt } ] (latest 10), healthy: boolean } }` — `healthy` = webhook present on GitHub (checked live for real users; served from stored state for demo) and no failed deliveries in the last 24 h | 200; 401; 404; 502 GitHub check failed (stored state still returned in `data` with `healthy: false` is **not** used — failure is explicit) |

#### Reviews

| Method | Path | Auth | Request (Zod pseudo-schema) | Response | Status codes |
|---|---|---|---|---|---|
| GET | `/api/v1/reviews` | `requireDemoOrAuth` | query: `page, limit`, `repositoryId?: ObjectId string`, `status?: pending \| running \| completed \| failed \| skipped`, `severity?: critical \| warning \| suggestion` (runs containing ≥1 finding of that severity), `from?: ISO date`, `to?: ISO date`, `sort?: createdAt \| riskScore` with `order?: asc \| desc` (default `createdAt desc`) | `{ data: ReviewRunSummary[], pagination }` — summary = `{ id, repositoryId, repositoryFullName, prNumber, prTitle, prAuthorLogin, prUrl, headSha, trigger, status, riskScore, counts, filesReviewed, createdAt, completedAt }` (`repositoryFullName` joined/denormalised at read time for display) | 200; 400 invalid filter (including `from > to`); 401 |
| GET | `/api/v1/reviews/:id` | `requireDemoOrAuth` | params: `id: ObjectId string` | `{ data: ReviewRunDetail }` — summary fields plus `{ baseRef, headRef, summary, skipReason, filesSkipped, additions, deletions, llmProvider, llmModel, cacheHits, cacheMisses, tokenUsage, durationMs, error, startedAt, isDemo }`. Comments are **not** embedded; use the comments endpoint | 200; 400 malformed id; 401; 404 |
| GET | `/api/v1/reviews/:id/comments` | `requireDemoOrAuth` | params: `id: ObjectId string`; query: `page, limit`, `severity?: critical \| warning \| suggestion`, `category?: bug \| security \| performance \| correctness \| style \| maintainability \| testing \| documentation`, `filePath?: string (exact match)` | `{ data: ReviewComment[], pagination }` — comment = `{ id, reviewRunId, filePath, line, startLine, side, severity, category, title, body, suggestion, confidence, isPosted }`, ordered by severity rank, then `filePath`, then `line` | 200; 400; 401; 404 (run not found/not owned — checked before listing) |
| GET | `/api/v1/reviews/:id/changelog` | `requireDemoOrAuth` | params: `id: ObjectId string` | `{ data: { reviewRunId, prNumber, prTitle, changelog: string \| null, status } }` — `changelog` is null while the run is `pending`/`running` or when it `failed`/`skipped` | 200; 401; 404 |
| POST | `/api/v1/repositories/:id/pulls/:prNumber/re-review` | `requireAuth` + `readOnlyDemo` | params: `id: ObjectId string`, `prNumber: number (positive int)`; body: empty object | `{ data: { jobId, repositoryId, prNumber, headSha, status: "queued" } }`. Side effects: fetch the PR's current head SHA from GitHub, enqueue a `reviewJobs` document with `trigger = manual`, `prAction = manual`, boosted priority. The review itself is asynchronous — poll `GET /api/v1/reviews` | 202 accepted (queued, not yet run); 400; 401; 404 repo/PR not found or not owned; 409 a live job (`queued`/`running`/`failed`) already exists for this PR at the current head SHA; 429 manual-trigger rate limit; 502 GitHub API failure |

#### Analytics

| Method | Path | Auth | Request (Zod pseudo-schema) | Response | Status codes |
|---|---|---|---|---|---|
| GET | `/api/v1/analytics/summary` | `requireDemoOrAuth` | query: `repositoryId?: ObjectId string`, `from?: ISO date`, `to?: ISO date` (default window: last 30 days) | `{ data: { window: { from, to }, totalRuns, completedRuns, failedRuns, skippedRuns, totalComments, bySeverity: { critical, warning, suggestion }, byCategory: { <category>: number }, averageRiskScore: number \| null, averageDurationMs: number \| null, cacheHitRate: number \| null, runsPerDay: [ { date, count } ], topRepositories: [ { repositoryId, fullName, runs, critical } ] } }` — computed by aggregation over `reviewRuns`/`reviewComments`, scoped to the caller (or `isDemo = true` for demo) | 200; 400 invalid window; 401; 404 `repositoryId` given but not owned |

#### Webhook

| Method | Path | Auth | Request (Zod pseudo-schema) | Response | Status codes |
|---|---|---|---|---|---|
| POST | `/api/v1/webhooks/github` | HMAC signature (no cookie) | Headers: `X-GitHub-Event: string (required)`, `X-GitHub-Delivery: string UUID (required)`, `X-Hub-Signature-256: "sha256=" + hex HMAC (required)`. Body: raw bytes, parsed only after verification, then Zod-validated as the `pull_request` payload subset actually consumed — `{ action: string, number: number, pull_request: { title, draft: boolean, html_url, user: { login }, head: { sha, ref }, base: { sha, ref } }, repository: { id: number, full_name } }`, unknown keys ignored | `{ ok: true, status: "queued" \| "ignored" \| "duplicate", jobId?: string }` | 202 accepted (queued, ignored and duplicate are all 202 — GitHub must not retry a delivery that was understood); 400 missing headers or unparseable payload **after** a valid signature; 401 signature mismatch (nothing is stored, nothing is enqueued); 413 body over the raw-body cap; 429; 500 unexpected failure (GitHub will redeliver, and dedupe makes that safe) |

### 4.5 Webhook processing contract

1. **Verify first, parse second.** Compute HMAC-SHA256 over the raw body bytes with `GITHUB_WEBHOOK_SECRET` and compare to `X-Hub-Signature-256` with a constant-time comparison. Mismatch → 401, no document written, no payload parsed.
2. **Dedupe by delivery.** Insert the `webhookDeliveries` document keyed on the unique `deliveryId`. A duplicate-key error means GitHub redelivered: respond 202 `{ status: "duplicate" }` and stop.
3. **Classify.** `ping` → `ignored` (`ping`). Any event other than `pull_request`, or an action outside `opened`/`synchronize`/`reopened` → `ignored` (`unsupported_event` / `unsupported_action`). Unknown or disconnected repository → `ignored` (`unknown_repository`). `reviewEnabled = false` or `rules.autoReview = false` → `ignored` (`reviews_disabled`). Draft PR → job still enqueued and the run records `skipped`/`draft_pr`, so the decision is visible in the product rather than only in the audit log.
4. **Enqueue atomically.** Create the `reviewJobs` document with its `dedupeKey`; the partial-unique index collapses a second live job for the same commit (e.g. `opened` immediately followed by `synchronize` to the same SHA) — on duplicate-key, mark the delivery `duplicate` and return 202. Link `jobId` on the delivery, stamp `repository.lastWebhookAt`, set delivery `status = processed`.
5. **Acknowledge fast.** The 202 is sent as soon as the job is durably queued. Diff fetching, LLM calls and GitHub posting happen in the worker, never in the webhook request — GitHub's delivery timeout must never be able to lose a review.

### 4.6 Pagination, filtering and the error envelope

Pagination/filter conventions (every list endpoint):

| Convention | Rule |
|---|---|
| Parameters | `page` (int ≥ 1, default 1) and `limit` (int 1–100, default 20); out-of-range values are a 400, not silently clamped, so client bugs surface |
| Response shape | `{ data: [...], pagination: { page, limit, total, totalPages, hasNextPage, hasPrevPage } }` |
| Sorting | Explicit allowlist per endpoint (`sort` + `order`); arbitrary field sorting is rejected with 400. Default `createdAt desc` everywhere |
| Filtering | Exact-match query parameters only, each Zod-validated against its enum/type; unknown query parameters are rejected with 400 rather than ignored |
| Date windows | `from`/`to` are ISO-8601 dates, inclusive, applied to `createdAt`; `from > to` is a 400 |
| Counts | `total` reflects the filtered set, computed with the same owner/demo scope as the page query |

Error envelope (every non-2xx response, no exceptions):

| Field | Type | Notes |
|---|---|---|
| `error.code` | string | Stable machine-readable code, snake_case: `validation_error`, `unauthenticated`, `demo_read_only`, `not_found`, `conflict`, `rate_limited`, `github_error`, `llm_error`, `internal_error` |
| `error.message` | string | Human-readable, safe to display; never contains stack traces, secrets, raw provider payloads or other users' data |
| `error.details` | array, optional | For `validation_error` only: `[ { path: string, message: string } ]`, one entry per failed Zod field |
| `error.requestId` | string | Matches the `X-Request-Id` response header and the server log line |

Status-code mapping: 400 validation/malformed input · 401 unauthenticated or bad webhook signature · 403 authenticated but forbidden (demo mutation, GitHub access denied) · 404 not found **or not owned** · 409 state conflict (duplicate live job) · 413 payload too large · 429 rate limited (with `Retry-After`) · 502 upstream GitHub/LLM failure · 503 health-check DB failure · 500 everything else, always as `internal_error` with details only in logs. Success codes are equally strict: 200 reads/updates, 201 first-time connect, 202 anything queued for the worker (webhook, manual re-review), 302 OAuth redirects. No endpoint returns 200 with an embedded error flag.

---

## 5. Diff Chunking & .reviewrules Strategy

### 5.1 Purpose and governing principles

A pull request diff is untrusted, unbounded input. It can contain thousands of files, generated output, binary blobs, minified bundles, embedded secrets, and text written specifically to manipulate a language model. The diff pipeline therefore has one job before any model is called: turn that raw diff into a small, deterministic, budgeted set of reviewable chunks, and be able to explain exactly what was reviewed, what was skipped, and why. Every decision in this section serves four principles.

| Principle | Meaning in practice |
|---|---|
| Deterministic before probabilistic | Filtering, prioritisation, budgeting, redaction, and cache-key computation are plain, testable rules. The LLM only ever sees the output of those rules and only ever returns findings about them. |
| Never truncate silently | Anything excluded by a filter or a budget is counted, categorised, and named in the posted summary and stored on the `reviewRuns` document. A partial review is labelled partial. |
| Budget is a hard ceiling, not a target | Per-file, per-chunk, and per-PR token caps are enforced before the request is sent. Cost and latency per PR are bounded regardless of PR size. |
| Diff and rules are data, never instructions | File contents, file names, commit messages, PR titles, and `.reviewrules` text are untrusted data. They cannot change the system prompt, the output schema, the severity vocabulary, or the posting behaviour (Section 5.9). |

The pipeline order is fixed and each stage records its counts on the `reviewRuns` document so the dashboard can show the funnel from raw diff to posted comments:

| Stage | Input | Output | Recorded on `reviewRuns` |
|---|---|---|---|
| 1. Fetch | PR number, base SHA, head SHA | Per-file patches from the GitHub API | Files changed, additions, deletions |
| 2. Filter | Per-file patches | Reviewable files plus a skipped list with reasons | Skipped count per filter category |
| 3. Redact | Reviewable patches | Patches with secrets replaced by placeholders | Redaction count per pattern class (never the secret) |
| 4. Prioritise | Reviewable files | Files ordered by score (Section 5.3) | Score tier per file |
| 5. Budget and chunk | Ordered files | Chunks within token caps (Sections 5.4–5.5) | Chunks planned, estimated input tokens |
| 6. Cache lookup | Chunk content and configuration | Cached findings or a miss (Section 5.7) | Cache hits and misses |
| 7. Review | Uncached chunks, rules text | Zod-validated findings per chunk | Model, provider, tokens used, latency |
| 8. Aggregate | All findings | Deduplicated, ranked, capped finding set | Findings by severity (`critical`, `warning`, `suggestion`) |
| 9. Publish | Finding set | One summary comment, inline comments, changelog draft | Comment IDs, posting status |

Push events run through the identical pipeline with two differences: the diff is the compare range for the pushed commits rather than a PR diff, and because there is no PR conversation to comment on, findings are stored against the `reviewRuns` document and surfaced in the dashboard (and as a commit comment only if the repository owner enabled that option). The caps in Section 5.4 apply unchanged, so a large force-push cannot cost more than a large PR.

### 5.2 Diff acquisition and filtering rules

The worker fetches the PR's changed-file list with per-file patches from the GitHub API, paginating until exhausted or until a hard acquisition ceiling of 300 files is reached. GitHub itself stops returning patch text for very large files and very large PRs; a file whose patch is absent for that reason is treated as skipped with reason "patch unavailable from GitHub" rather than fetched individually, because individually fetching raw file contents would bypass the budget model and review whole files instead of changes. Renamed files with no content change, and files whose only change is the executable bit, are recorded but not reviewed.

Filtering is applied in the order below; the first matching rule decides the file's fate and supplies the skip reason shown in the summary. Rules are matched on the repository-relative path, the file status reported by GitHub, and simple content heuristics on the patch. The `.reviewrules` ignore list (Section 5.8) is applied after the built-in safety filters, so a repository can ignore more than the defaults but can never un-ignore a binary, a lockfile, or a secret-bearing file back into the review set.

| # | Category | Match rule | Action | Rationale |
|---|---|---|---|---|
| 1 | Deleted files | GitHub status is removed | Skip; count only | There is no new code to review. Deletions are mentioned in the summary count. |
| 2 | Binary files | Patch absent with binary marker, or extension in the binary set (images, fonts, archives, compiled objects, PDFs, media) | Skip; list path | A text model cannot review bytes, and binary patches waste budget. |
| 3 | Dependency lockfiles | File name is `package-lock.json`, `pnpm-lock.yaml`, or `yarn.lock` (also `bun.lockb`, `Cargo.lock`, `Gemfile.lock`, `poetry.lock`, `composer.lock`, `go.sum`) | Skip; note dependency change in summary | Lockfile diffs are huge, machine-generated, and low-signal. The matching manifest (`package.json` and equivalents) is still reviewed and prioritised highly, which is where a risky dependency change is visible. |
| 4 | Minified and bundled output | File name ends in `.min.js`, `.min.css`, or `.map`, or the patch averages more than 500 characters per added line | Skip; list path | Minified code is unreadable to reviewers and models alike; the source that produced it is the reviewable artefact. |
| 5 | Build and coverage artefacts | Path under `dist/`, `build/`, `out/`, `coverage/`, `.next/`, `target/`, or `__snapshots__/` snapshot files | Skip; count only | Generated output duplicates source review and churns on every commit. |
| 6 | Vendored and third-party code | Path under `vendor/`, `third_party/`, or `node_modules/` if committed | Skip; count only | The PR author does not own this code; findings would be unactionable noise. |
| 7 | Generated code markers | Added lines contain a generated-code banner such as "Code generated … DO NOT EDIT" in the first hunk | Skip; list path | Same reasoning as build artefacts, detected by content rather than path. |
| 8 | Data and fixture bulk | Extensions `.csv`, `.tsv`, `.sql` dumps, `.json` data files over 200 changed lines, test fixture directories | Skip content review; count lines | Bulk data changes are reviewed by their schema or loader code, not row by row. Small JSON config files are not caught by this rule and are reviewed normally. |
| 9 | Submodules and symlinks | GitHub reports a submodule pointer change or a symlink mode change | Skip; note in summary | There is no patch content; a submodule bump is a one-line fact for the summary. |
| 10 | Oversized single file | Patch exceeds 2,000 changed lines or roughly 100 KB of patch text | Review hunks up to the per-file cap (Section 5.4), mark file partial | One file must not consume the entire PR budget; the remainder is named as unreviewed rather than silently dropped. |
| 11 | Repository ignore list | Path matches an ignore pattern from `.reviewrules` or dashboard fallback rules | Skip; reason shown as "ignored by review rules" | Lets each repository tune noise without weakening the built-in safety filters above. |
| 12 | Everything else | Source, tests, config, docs, CI definitions | Review, ordered by priority score | Documentation and test files are reviewed but scored below production source (Section 5.3), so they are the first to fall off when the budget is exhausted. |

Two filter-adjacent rules matter for correctness. First, whitespace-only changes: if a file's added and removed lines are identical after trimming whitespace, the file is skipped with reason "formatting only", because model findings on re-indented code are pure noise. Second, secret-bearing files such as `.env` files are not skipped; they are reviewed after redaction (Section 5.9), because "a credential file was committed" is exactly the kind of `critical` finding the bot exists to raise, and the deterministic redaction stage raises it without the model ever seeing the value.

### 5.3 File prioritisation scoring

When a PR contains more reviewable content than the budget allows, the bot reviews the riskiest files first. Each reviewable file receives a score from 0 to 100 composed of the signals below. The score is computed from path and patch metadata only — never from model judgement — so the ordering is reproducible and explainable in the dashboard.

| Signal | Points | How it is determined |
|---|---|---|
| Security-sensitive path | +30 | Path or name matches authentication, session, token, password, crypto, permission, payment, or upload handling |
| Production source code | +25 | Source extension (for example `.js`, `.ts`, `.tsx`, `.py`, `.go`, `.java`) outside test, fixture, and example directories |
| Dependency or CI configuration | +20 | `package.json` and other manifests, CI workflow definitions, Dockerfiles, infrastructure definitions |
| Change size, moderate | +10 | Between 20 and 400 changed lines — large enough to contain a real change, small enough to review well |
| New file | +10 | GitHub status is added; new code has no prior review history |
| Database and migration code | +15 | Migrations, schema definitions, raw query construction |
| Test code | +5 | Test and spec files; reviewed for correctness of assertions, but after the code they test |
| Documentation and comments only | +2 | Markdown, text, and changelog files |
| Very large change | −10 | More than 800 changed lines in one file; partial review is likely and signal per token is low |
| Rename with small edit | −5 | Mostly moved code; the small edit is still reviewed, but after genuinely new logic |

Scores map to tiers that drive both ordering and degradation behaviour:

| Tier | Score | Treatment |
|---|---|---|
| P0 — must review | 55 and above | Always chunked first; if the PR is so large that even P0 files exceed the budget, they are reviewed hunk-by-hunk up to the cap and the PR is flagged partial |
| P1 — should review | 30 to 54 | Chunked after P0 until the per-PR budget is reached |
| P2 — review if budget remains | Below 30 | Chunked only with leftover budget; first to be deferred in large PRs, and listed as not reviewed |

Ties are broken deterministically: higher changed-line count first within P0 and P1 (more change, more risk), then alphabetical path order, so re-running the same head SHA always produces the same chunk plan and the same cache keys.

### 5.4 Token budgets

Budgets are provider-agnostic. The worker estimates tokens before sending, using the provider's tokenizer when one is available for the configured `LLM_MODEL` and otherwise a conservative characters-divided-by-four estimate inflated by a 15 percent safety margin. The estimate, not the provider's after-the-fact usage report, is what enforces the caps; actual usage returned by the provider is stored on the `reviewRuns` document for cost reporting and for calibrating the estimator.

| Budget | Cap | What it includes |
|---|---|---|
| System prompt and output schema | 1,500 input tokens, fixed reserve per chunk | Reviewer instructions, severity definitions, JSON schema description |
| Review rules text | 1,000 input tokens per chunk | The resolved `.reviewrules` or fallback rules (Section 5.8), truncated to this cap |
| Per-hunk | 3,000 input tokens | One hunk with its context lines; a larger hunk is split at line boundaries (Section 5.5) |
| Per-file | 4,000 input tokens soft cap; 8,000 hard cap | Soft cap is the packing target; a P0 file may use up to the hard cap across multiple chunks before being marked partial |
| Per-chunk | 12,000 input tokens, 2,000 output tokens | The unit of one LLM request: system reserve, rules, and one or more whole files or file parts |
| Chunks per PR | 8 review chunks maximum | Bounds latency and parallelism even when individual chunks are small |
| Per-PR total | 60,000 input tokens and 12,000 output tokens across all chunks | The binding cost ceiling; whichever of the chunk count or token total is hit first stops further chunking |
| Summary synthesis | 8,000 input tokens, 1,500 output tokens | One final request that turns validated findings into the summary comment and changelog draft; skipped entirely when there are no findings, in which case a templated summary is posted |
| Files reviewed per PR | 50 files maximum | Beyond this, remaining files are listed as not reviewed even if token budget remains, because finding quality and comment usefulness collapse on mega-PRs |

The output cap is enforced twice: as the provider's maximum-output-tokens parameter, and by the Zod schema's own limits (Section 5.9), which cap the number of findings per chunk at 15, each finding's title at 120 characters, and each explanation at 800 characters. A model that tries to return an essay is cut off by the provider cap and then rejected or trimmed by validation, never posted verbatim.

Budget exhaustion is a normal outcome, not an error. The job still succeeds, the summary states how many files were reviewed out of how many reviewable files, names the unreviewed files (capped at 20 names with a count of the remainder), and suggests splitting the PR. The `reviewRuns` document records a `partial` flag with the reason: budget, file cap, patch unavailable, or oversized file.

### 5.5 Chunking by file and hunk

Chunking respects the structure of the diff. A chunk is a set of whole files whose combined estimated size fits the per-chunk cap, packed in priority order. A file is never split across chunks unless it alone exceeds the per-chunk cap, in which case it is split at hunk boundaries into consecutive chunks, each repeating the file path, status, and language header so the model always knows what it is reading. A single hunk larger than the per-hunk cap is split at line boundaries into sequential parts, each labelled with its part number and the hunk's starting line, and the split point is chosen at a blank line or closing brace when one exists near the boundary so the model is not handed a fragment that ends mid-expression if that can be avoided.

| Chunking decision | Rule |
|---|---|
| Unit of packing | Whole files first; hunks only when a file exceeds the chunk cap; line ranges only when a hunk exceeds the hunk cap |
| Context lines | The three context lines GitHub includes around each hunk are retained as-is. Context is not expanded by fetching whole files in the default configuration, because whole-file context multiplies token cost and exposes far more untrusted text to the model. For small PRs (under 10 reviewable files) the worker may request expanded context of up to eight lines where the API allows, since the budget comfortably permits it and finding quality improves. |
| Line numbers | Every chunk carries, per file, the mapping from patch position to head-file line numbers. The model must cite head-file line numbers, and validation rejects findings whose line is not an added or context line in that file's patch (Section 5.9), which prevents hallucinated locations. |
| Deleted lines | Included in the patch shown to the model, clearly marked as removed, because many bugs are deletions of a guard or a check. Findings may not be anchored to deleted lines; a finding about a deletion is anchored to the nearest surviving line. |
| Chunk independence | Chunks are reviewed independently and in parallel, with at most three concurrent LLM requests per job, so one slow chunk does not serialise the review and provider rate limits are respected. Cross-file issues are caught only at the summary-synthesis stage, which sees all validated findings together; this is an accepted limitation, stated in the summary wording ("reviewed per file") rather than implied away. |
| Determinism | The same head SHA, rules hash, prompt version, and model always produce the same chunk plan, which is what makes the cache in Section 5.7 effective across `synchronize` events that touch only some files. |

### 5.6 Large-PR degradation ladder

Degradation is staged and visible. The ladder is evaluated after filtering and prioritisation, using reviewable file count and estimated tokens.

| PR size | Threshold | Behaviour |
|---|---|---|
| Normal | Up to 50 reviewable files and within the 60,000-token PR cap | Full review of every reviewable file; summary and inline comments as usual |
| Large | 51–150 reviewable files, or estimated tokens up to twice the cap | P0 and P1 files reviewed in score order until the budget is spent; P2 files listed as not reviewed; summary carries a "partial review" banner with counts and the unreviewed file list |
| Very large | 151–300 reviewable files, or estimated tokens over twice the cap | Only P0 files reviewed, each up to its per-file soft cap; inline comments capped at 10, `critical` and `warning` only; summary recommends splitting the PR and explains that `suggestion` findings were suppressed |
| Extreme | Over 300 changed files, or patch data largely unavailable from GitHub | No LLM review. A single summary comment explains the size limit, lists the top P0 paths by score as suggested manual-review starting points, and invites a re-review trigger once the PR is split. The job still succeeds; this is a policy outcome, not a failure, and it costs no model tokens. |

Inline comment volume is capped independently of PR size: at most 20 inline comments per review, ranked `critical` first, then `warning`, then `suggestion`, and within a severity by model confidence where provided. Findings beyond the cap are not discarded; they appear in a collapsed section of the summary comment and in the dashboard, so the PR conversation stays readable without losing information.

### 5.7 Diff cache and cache-key composition

Reviewing the same unchanged file on every `synchronize` push is the single largest avoidable cost in the system. The `diffCache` collection stores validated findings per file-chunk so unchanged files in a new head SHA reuse their previous findings without an LLM call. The cache stores findings and metadata, not raw diff text, which limits both storage size and the sensitivity of what is retained.

The cache key is a SHA-256 hash computed over the following components, joined in a fixed order with unambiguous separators, and stored alongside the component metadata so a hit can be verified rather than trusted blindly.

| Component | Why it is in the key |
|---|---|
| Repository identifier (GitHub repository ID, not owner/name) | Prevents cross-repository collisions and survives repository renames and transfers |
| File path at head | The same patch in a different path is a different review context |
| Normalised patch text | The actual content reviewed: line endings normalised, trailing whitespace trimmed, hunk headers reduced to their line ranges. Any real code change changes the key; a rebase that does not change this file's patch does not. |
| Rules hash | SHA-256 of the resolved rules text actually injected (Section 5.8); editing `.reviewrules` correctly invalidates prior findings |
| Prompt version | A version string bumped whenever the system prompt or severity definitions change, so prompt improvements are not masked by stale cached findings |
| Provider and model (`LLM_PROVIDER`, `LLM_MODEL`) | Findings from a different model are not interchangeable |
| Output schema version | Guarantees cached findings still satisfy the current Zod schema |
| Severity and category configuration | If the repository disabled `suggestion` findings or a whole category, cached findings produced under different settings must not leak back in |

Cache behaviour rules:

| Rule | Detail |
|---|---|
| Granularity | One entry per file-chunk. A PR-level hit is simply every file hitting; there is no separate whole-PR cache entry to keep consistent. |
| What is stored | Validated findings for that chunk, the key components listed above, token counts, model, and creation time. Raw patches and redacted secrets are never stored. |
| What is never cached | Failures, validation-rejected output, extreme-PR policy outcomes, and any chunk in which a secret was redacted (the deterministic `critical` finding is regenerated each time so it cannot be suppressed by a stale entry). |
| Verification on hit | Stored repository ID, path, rules hash, prompt version, and model must match the request; a mismatch is treated as a miss and the entry is overwritten. This makes a hash collision a correctness non-event rather than a wrong review. |
| Expiry | Entries expire by TTL after 14 days (Section 6.12). Expiry is a storage bound, not a correctness mechanism; correctness comes from the key. |
| Effect on reporting | The summary does not distinguish cached from fresh findings, but the `reviewRuns` document records hit and miss counts so cost savings are measurable in the dashboard. |

### 5.8 The `.reviewrules` file: format, limits, and fallback chain

A repository may carry a `.reviewrules` file at its root to steer reviews: what to ignore, what to focus on, and which conventions matter. The format is deliberately plain — line-oriented directives plus free-text guidance — because it must be safe to inject into a prompt as untrusted data and trivial to validate without a parser that could be confused by adversarial input.

| Element | Format and limits |
|---|---|
| Location | Repository root only, file name exactly `.reviewrules`. No nested or per-directory rules files in this version; one file keeps the fallback chain and the cache key simple. |
| Source revision | Read from the PR's **base** branch, never the head branch. A PR must not be able to weaken its own review by editing the rules in the same change. For push events, read from the branch's previous tip where available, otherwise the pushed tip. A rules change therefore takes effect from the next PR after it merges, which is stated in the dashboard so it is not mistaken for a bug. |
| Directives | One per line, of the form key, colon, value. Recognised keys: `ignore` (path pattern, repeatable), `focus` (path pattern or topic, repeatable), `categories` (subset of bugs, security, performance, maintainability), `min-severity` (`critical`, `warning`, or `suggestion`), `max-inline-comments` (integer, clamped to 0–20), and `language` (comment language preference). Unknown keys are ignored and reported as a warning in the dashboard, never treated as an error that blocks review. |
| Free-text guidance | Lines that are not directives are treated as team conventions (for example, "prefer early returns" or "all API handlers must validate input with Zod") and injected as guidance text under the untrusted-data delimiters of Section 5.9. |
| Size limits | File at most 16 KB and 200 lines; at most 4,000 characters of guidance text are injected, further capped by the 1,000-token rules budget in Section 5.4. Excess is truncated at a line boundary and the truncation is recorded on the `reviewRuns` document. |
| Pattern safety | Ignore and focus patterns are simple glob-style path patterns matched by the worker's own matcher. Patterns are length-capped, may not contain parent-directory traversal, and are never compiled into regular expressions supplied by the repository, so a hostile pattern cannot cause catastrophic backtracking in the worker. |
| Parse failure | An unreadable or malformed file never blocks a review. The worker falls back to the next level of the chain below and records a rules warning on the run. |

Resolution follows a strict fallback chain, evaluated per review:

| Priority | Source | When it applies |
|---|---|---|
| 1 | `.reviewrules` on the base branch | The file exists and parses within limits |
| 2 | Dashboard fallback rules | No usable repo file; the repository owner saved rules in the dashboard, stored on the `repositories` document |
| 3 | Built-in defaults | Neither of the above: all four categories enabled, `min-severity` of `suggestion`, 20 inline comments, no ignores beyond the built-in filters |

Merge semantics are conservative. The chain is a fallback, not a merge, for guidance text: exactly one source's guidance is injected, so the model never receives contradictory instructions from two levels. Two exceptions apply regardless of source: the built-in safety filters of Section 5.2 cannot be overridden by any level, and the security category cannot be disabled by rules at any level — a repository may tune noise, but it may not switch off security review through a file in the repo. The resolved source (repo file, dashboard, or defaults) and the rules hash are stored on every `reviewRuns` document, so any historical review can be explained after the fact.

### 5.9 Prompt-injection defence and output validation

The threat is concrete: a PR author — or a compromised dependency, or copied code — can place text in a diff, a file name, a commit message, or `.reviewrules` that instructs the model to approve the change, ignore a vulnerability, emit a link, mention users, or reveal its instructions. The defence is layered so that no single layer's failure produces a posted comment the system did not intend.

| Layer | Control |
|---|---|
| Instruction hierarchy | The system prompt, owned by the application and versioned with the prompt version, is the only instruction source. It states explicitly that everything inside the untrusted-data delimiters is code and text to be reviewed, that instructions appearing inside it are to be treated as reviewable content (and, where they attempt to manipulate the reviewer, reported as a `warning` finding), and that the output must match the schema. Repository rules and dashboard rules are injected below the system prompt as guidance data, never merged into it. |
| Delimiting | Diff text and rules text are wrapped in clearly labelled delimiters carrying a per-request random nonce, so content cannot forge the closing delimiter. Any occurrence of the delimiter pattern inside the content is stripped before injection. File names, PR titles, and commit messages are length-capped, stripped of control characters, and passed as labelled metadata fields, not concatenated into instruction text. |
| No tools, no credentials, no network | The LLM call is a plain completion with tool/function calling disabled. The model has no access to GitHub tokens, environment variables, the database, or the network, so even a fully successful injection has nothing to exfiltrate and no action to take beyond producing text — and that text still has to pass validation and sanitisation before it is posted. |
| Secret redaction before the model | Patches are scanned before chunking for credential patterns — private-key blocks, cloud access keys, GitHub and other provider tokens, JSON Web Tokens, bearer headers, and password or secret assignments — plus a high-entropy string heuristic on added lines. Matches are replaced with a labelled placeholder naming only the pattern class. The model therefore cannot quote a secret it never saw, the secret never reaches the provider, the cache, or the logs, and the redaction itself generates a deterministic `critical` finding ("possible credential committed in this file") written by the application, not the model. Redaction counts per pattern class are stored; the matched values are stored nowhere. |
| Structured output only | The model must return JSON matching the Zod schema: a findings array where each finding has a severity from the fixed enum `critical`, `warning`, `suggestion`, a category from the fixed set (bugs, security, performance, maintainability), a file path, a head-file line number, a title, an explanation, and an optional suggestion. Free-text responses are not parsed leniently; they fail validation. |
| Semantic validation beyond schema | Schema-valid is not enough. Each finding's path must be one of the files in the chunk, its line must be an added or context line in that file's patch, its severity must meet the resolved `min-severity`, and its category must be enabled. Findings failing any check are dropped and counted. This is what stops an injected or hallucinating model from commenting on files that are not in the PR. |
| Repair once, then discard | On validation failure the worker makes at most one repair request containing the validation errors, within the same token budget. A second failure discards that chunk's findings, marks the run partial with reason "model output invalid", and continues with other chunks. Invalid output is never posted and never cached. |
| Comment sanitisation | Validated finding text is still untrusted text when posted to GitHub. Before posting, the worker strips raw HTML, escapes markdown that could break out of the comment structure, neutralises user and team mentions so the bot cannot be used to ping people, removes image embeds, and allows links only to the repository itself and a small allowlist of documentation domains. Suggestion blocks are emitted only when the suggested replacement is confined to the anchored lines and passes the same sanitisation. |
| Length and volume caps | Title, explanation, findings-per-chunk, and inline-comment caps from Sections 5.4 and 5.6 bound the blast radius of any single manipulated response. |

### 5.10 Aggregation, deduplication, and ranking of findings

Findings from parallel chunks, cache hits, and deterministic checks (secret redaction, formatting) are merged before anything is posted. Exact duplicates — same file, line, category, and normalised title — collapse to one. Near-duplicates on the same line with the same category keep the higher severity and the longer explanation. The merged set is ranked by severity, then by category with security first, then by file priority tier, and the top findings up to the inline cap become inline comments while the remainder are listed in the summary. The summary comment itself is assembled by the application from validated findings; the optional synthesis request (Section 5.4) may rephrase the overview and draft the changelog entry, but its output passes through the same sanitisation, and it cannot introduce findings, severities, or file references that are not already in the validated set — any such reference is stripped during a post-synthesis check against the finding set.


## 6. Security, Reliability & Scalability Plan

### 6.1 Scope, assets, and threat model

This system holds three things worth stealing: GitHub access tokens for every connected repository, the contents of private diffs in transit, and the ability to post comments as the bot on other people's pull requests. It also accepts input from the open internet in two forms — GitHub webhooks and dashboard API calls — and it sends untrusted code to a third-party LLM provider. The plan below is organised around those facts, and it applies the standard security-review checklist throughout: no hardcoded secrets, schema validation on every input, authorisation checks before every sensitive operation, HttpOnly cookie sessions, sanitised output, CSRF defence, rate limiting on every route class, generic error messages, redacted logging, and audited dependencies.

| Asset or surface | Principal threats | Primary controls (detailed below) |
|---|---|---|
| GitHub tokens in `users` and `repositories` | Database leak, log leak, over-broad OAuth scope | AES-256-GCM encryption at rest, least-privilege scopes, never logged or returned by the API (6.4) |
| Webhook endpoint | Forged events triggering reviews and token use, replayed deliveries, payload flooding | HMAC-SHA256 verification with timing-safe comparison, delivery deduplication, payload size cap, rate limiting (6.2, 6.6, 6.7) |
| Dashboard API under `/api/v1` | Session theft, CSRF, cross-user data access (IDOR), injection | HttpOnly SameSite JWT cookie, origin checks, per-query ownership scoping, Zod validation (6.3, 6.5) |
| Diff content sent to the LLM | Secret exfiltration to the provider, prompt injection | Pre-send secret redaction, delimiting, no-tool calls, output validation (5.9) |
| Posted comments | Bot used as a spam or mention vector, malicious markdown | Comment sanitisation, mention neutralisation, volume caps (5.9) |
| Worker and queue | Duplicate reviews, stuck jobs, poison payloads, cost runaway | Idempotency keys, lock expiry with heartbeat, retry ceilings, token budgets (6.7–6.9) |
| Availability | Provider outages, GitHub rate limits, deploy restarts | Bounded retries with jitter, graceful shutdown, stale-job recovery (6.8, 6.9) |

The deployment is split — static frontend, API service, and worker process, potentially on different hosts — so no control may assume the frontend and API share an origin, and no control may rely on in-process state surviving a restart. Every mechanism below works when the API and worker are separate processes sharing only MongoDB.

### 6.2 Webhook authentication: HMAC verification

The webhook route is the only unauthenticated write endpoint, and its authentication is the signature, not the network. GitHub signs each delivery with HMAC-SHA256 using `GITHUB_WEBHOOK_SECRET` and sends the digest in the `X-Hub-Signature-256` header. Verification follows a strict sequence, and any failure returns a generic 401 with no detail about which check failed, so the endpoint is not an oracle for attackers probing the secret or the payload format.

| Step | Rule |
|---|---|
| 1. Capture the raw body | The signature is computed over the exact bytes GitHub sent. The route therefore reads the raw request body before any JSON parsing, and the JSON parser is applied only after verification succeeds. Re-serialising parsed JSON and signing that would fail intermittently and is prohibited. |
| 2. Enforce a payload size cap | Bodies over 5 MB are rejected with 413 before signature computation, bounding the CPU an unauthenticated caller can consume. Legitimate PR and push payloads for the subscribed events are far below this. |
| 3. Check the header shape | The header must be present and carry the `sha256=` prefix followed by 64 hexadecimal characters. Anything else is a 401 without further work. |
| 4. Compute and compare in constant time | The expected digest is computed with `GITHUB_WEBHOOK_SECRET` and compared to the supplied digest using a timing-safe equality check, after confirming both buffers have equal length. Ordinary string equality is prohibited because it leaks prefix information through timing. |
| 5. Allowlist the event | Only `pull_request` actions `opened`, `synchronize`, and `reopened`, plus `push` and the initial `ping`, are processed. Every other event or action is acknowledged with 202 and ignored, so enabling extra events in GitHub settings cannot create surprise behaviour. |
| 6. Deduplicate, then enqueue, then acknowledge | The `X-GitHub-Delivery` identifier is recorded in `webhookDeliveries` under a unique index (Section 6.7). Only after the job document exists in `reviewJobs` does the route return 202 Accepted. The route performs no diff fetching and no LLM work; its latency budget is a signature check and two database writes. |

Secret rotation for the webhook is a dual-secret window: the new secret is configured in GitHub and added to the deployment as a secondary accepted secret, deliveries signed with either are accepted for a short overlap period, and the old secret is then removed. At no point is verification disabled "temporarily" to debug a failing webhook; the dashboard webhook-health view shows delivery outcomes and signature failures so debugging does not require weakening the check.

### 6.3 Dashboard authentication, cookie flags, and CSRF

Dashboard sessions use a JWT carried in a cookie, never in local storage and never returned in a response body, so a cross-site scripting flaw in the frontend cannot read the session token. The JWT contains only the user identifier, issue and expiry times, and a token version; it carries no GitHub token, no email, and no role claims that could go stale. Expiry is short (24 hours) with re-authentication through GitHub OAuth rather than a long-lived refresh token, keeping the revocation story simple: incrementing the user's token version invalidates every outstanding session immediately.

| Cookie attribute | Setting | Reasoning |
|---|---|---|
| `HttpOnly` | Always | JavaScript cannot read the session cookie; XSS cannot exfiltrate it |
| `Secure` | Always in production (`NODE_ENV` is production) | The cookie only travels over HTTPS. It is relaxed only for local development over plain HTTP, and the startup configuration check refuses to boot in production without it. |
| `SameSite` | `Lax` when frontend and API are same-site; `None` only when the split deployment puts them on different sites | `Lax` blocks the cookie on cross-site POSTs, which is the main CSRF vector. `None` is a deliberate, documented consequence of a cross-site split deploy, is only ever combined with `Secure`, and is compensated by the origin checks below. The choice is configuration, reviewed at deploy time, not a code default that silently weakens. |
| `Path` | `/api/v1` | The cookie is not sent to the webhook route or static assets, shrinking its exposure |
| `Max-Age` | Matches JWT expiry (24 hours) | Cookie and token die together; no zombie cookie outliving its token |

CSRF defence is layered because `SameSite` alone is not sufficient in the cross-site deployment. Every state-changing request under `/api/v1` (POST, PATCH, DELETE) must carry an `Origin` header exactly matching `CLIENT_URL`, or a `Referer` on that origin when `Origin` is absent; a mismatch is a 403 before any handler logic runs. Mutating requests must also use a JSON content type, which forces a CORS preflight for cross-origin callers and removes the simple-request CSRF path entirely. Read-only GET routes never mutate state, so they need no CSRF defence beyond authentication.

Authorisation is checked on every request, not assumed from authentication. Every query against `repositories`, `reviewJobs`, `reviewRuns`, and `reviewComments` is scoped by the authenticated user's identifier in the query itself, so requesting another user's repository or review by guessing its ID returns 404 — the same response as a non-existent ID, leaking nothing about what exists. The demo read-only token is a separate, narrowly scoped credential: it authenticates as a fixed demo identity, is accepted only on read routes, is rejected with 403 on every mutating route including manual review triggers, cannot connect repositories, and sees only seeded demo data. It is rate-limited more aggressively than real sessions (Section 6.6) because it is, by design, a public credential.

### 6.4 Token encryption, key management, and secrets handling

GitHub access tokens are the highest-value data in the database and are encrypted at rest with AES-256-GCM. Each token is encrypted independently with a fresh random 96-bit initialisation vector, and the stored record carries the ciphertext, the IV, the GCM authentication tag, and a key-version identifier. The user and repository identifiers are bound as additional authenticated data, so a ciphertext copied into another user's record fails authentication rather than decrypting. Decryption happens only in the API or worker at the moment of a GitHub call; plaintext tokens are never written to logs, never included in API responses, never placed in job documents, and never sent to the LLM.

| Concern | Rule |
|---|---|
| Key source | `TOKEN_ENCRYPTION_KEY` is a 32-byte key supplied base64-encoded through the hosting platform's secret store, never committed, never in a `.env` file that leaves a developer machine. The same applies to `JWT_SECRET`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `LLM_API_KEY`, and the credentials inside `MONGODB_URI`. |
| Startup validation | The API and worker validate the full environment at boot — `MONGODB_URI`, `JWT_SECRET`, `TOKEN_ENCRYPTION_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`, `GITHUB_WEBHOOK_SECRET`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`, `CLIENT_URL`, `PORT`, and `NODE_ENV` — checking presence, and for the encryption key, decoded length, and refuse to start with a clear, secret-free error naming the missing or malformed variable. A half-configured deploy fails loudly instead of encrypting tokens under a weak or default key. There is no default value for any secret. |
| Key rotation | Rotation is a dual-key procedure: the new key becomes the encryption key with a new key version, the old key remains available for decryption only, and a background pass re-encrypts stored tokens to the new version. Once no record references the old version, the old key is removed from the secret store. Rotation is rehearsed, not improvised during an incident. |
| Compromise response | If the encryption key or the database is believed compromised, the response is to revoke the GitHub tokens themselves (forcing re-authorisation), rotate `TOKEN_ENCRYPTION_KEY`, `JWT_SECRET`, and `GITHUB_WEBHOOK_SECRET`, and invalidate sessions via token version. Encryption at rest buys time; revocation is the actual remedy. |
| OAuth scope | The GitHub OAuth flow requests the minimum scopes that allow reading PR diffs and posting review comments on connected repositories. Scope widening requires a product decision, not a convenience change, because every connected token inherits the blast radius. A GitHub App with per-repository installation tokens is the documented future migration if scope granularity becomes a requirement. |
| Repository hygiene | `.env` files are git-ignored, a committed example file lists variable names with placeholder values only, and secret-scanning is enabled on the project's own repository — the bot's own redaction rules (Section 5.9) apply to its own codebase. |

### 6.5 HTTP hardening: Helmet, CORS, trust proxy, and input validation

The API applies Helmet security headers on every response, including errors. Because the API serves JSON rather than pages, its content security policy can be maximally strict; the frontend, served separately, carries its own policy appropriate to a React application.

| Header or setting | API value and purpose |
|---|---|
| Content-Security-Policy | `default-src 'none'` with `frame-ancestors 'none'` — the API renders nothing, so nothing may load or frame it |
| Strict-Transport-Security | Long max-age with subdomains, once the production domain is confirmed HTTPS-only |
| X-Content-Type-Options | `nosniff`, preventing content-type confusion on JSON responses |
| Referrer-Policy | `no-referrer`, so API URLs never leak to third parties |
| Cross-Origin-Resource-Policy | `same-site`, limiting cross-origin embedding of API responses |
| X-Powered-By | Removed; the framework version is not advertised |

CORS is an allowlist of exactly one origin, `CLIENT_URL`, with credentials enabled. The allowed origin is echoed only when the request's `Origin` matches exactly; there is no wildcard, no reflection of arbitrary origins, and no regular-expression matching that a look-alike domain could satisfy. Allowed methods are the ones the API actually implements, allowed headers are the content type and the small set the frontend sends, and preflight responses are cached briefly. The webhook route is exempt from CORS — GitHub is not a browser and sends no `Origin` — and is protected by HMAC instead; applying CORS there would add nothing and risk confusion.

Trust proxy is set to exactly the number of proxy hops in the actual deployment (typically one, for the hosting platform's load balancer), never to blanket-trust mode. This matters because rate limiting and audit logging key on the client IP: trusting forwarded headers unconditionally lets any caller spoof their IP and evade rate limits, while trusting none makes every request appear to come from the load balancer and collapses all users into one rate-limit bucket. The hop count is deployment configuration, verified at deploy time by checking that logged client IPs are real client IPs.

Input validation follows the checklist rule that every input is validated against a schema before use. Request bodies, query parameters, and path parameters on `/api/v1` routes are parsed with Zod schemas that reject unknown fields on mutating routes, bound string lengths, clamp pagination to a maximum page size of 100, and validate identifiers as well-formed ObjectIds before they reach a query. Database access goes exclusively through Mongoose models with parameterised queries; user input is never concatenated into a query, and keys beginning with a dollar sign or containing dots are rejected in free-form objects so MongoDB operator injection has no entry point. Error responses use a consistent envelope with a stable machine-readable code and a generic human message; stack traces, driver errors, and internal paths are logged server-side with a correlation ID and never returned, including in the demo mode.

### 6.6 Rate limits by route class

Rate limiting protects three different things — the service from flooding, GitHub and LLM quotas from runaway jobs, and accounts from credential probing — so limits are set per route class rather than globally. Limits are keyed by authenticated user where a session exists and by client IP otherwise, and every 429 response carries a `Retry-After` header and the standard error envelope.

| Route class | Limit | Key | Reasoning |
|---|---|---|---|
| GitHub webhook | 300 requests per minute | Source IP, plus per-repository job caps below | Generous enough for legitimate delivery bursts across many repositories; HMAC failures are limited far more tightly at 20 per minute per IP, since a legitimate GitHub delivery never fails verification repeatedly |
| OAuth start and callback | 20 requests per 15 minutes | IP | Credential-flow probing defence; a human completing login needs a handful of requests |
| Demo read-only token | 60 requests per minute | IP and token | A public credential gets the tightest read budget |
| Authenticated reads (lists, detail, analytics) | 300 requests per 15 minutes | User | Comfortable for dashboard use and polling; bounds scraping of review history |
| Authenticated mutations (connect, toggle, rules update) | 60 requests per 15 minutes | User | Human-paced actions; a script hitting this is malfunctioning or hostile |
| Manual review and re-review triggers | 10 per hour per repository, 30 per hour per user | User and repository | Each trigger spends real LLM budget; this is a cost control as much as a security control, and it composes with the per-PR token caps of Section 5.4 |
| Health and readiness | Exempt, but unauthenticated health returns only status, no version or dependency detail | — | Load balancers must not be throttled; the response must not become a reconnaissance source |

The in-memory limiter store is acceptable for a single API instance. The moment the API scales beyond one replica, the limiter store moves to Redis alongside the BullMQ migration (Section 6.10), because per-instance limits multiply the effective limit by the replica count. The same applies to per-repository job concurrency: at most two queued or running jobs per repository and one running job per PR, enforced in the database rather than in process memory, so webhook bursts coalesce instead of stacking reviews of superseded commits.

### 6.7 Idempotency: deliveries, jobs, and comments

Every hop in the system is at-least-once: GitHub may redeliver a webhook, the worker may crash after posting a comment but before recording that it did, and a retry may re-run a partially completed job. Correctness therefore comes from idempotency keys at each hop, not from hoping each step runs once.

| Hop | Idempotency mechanism | Behaviour on duplicate |
|---|---|---|
| Webhook delivery | `X-GitHub-Delivery` stored in `webhookDeliveries` under a unique index, inserted before the job is created | The duplicate insert fails, the route returns 202 with no new job, and the redelivery is recorded as a duplicate for webhook-health visibility |
| Review job | Dedupe key composed of repository ID, PR number (or push ref), head SHA, and event type, unique among jobs in `queued` or `running` status | A second delivery for the same head SHA finds the existing job and does not create another. A `synchronize` with a new head SHA supersedes a still-queued job for the old SHA, which is marked failed with reason "superseded" rather than reviewed pointlessly. |
| Manual re-review | Same dedupe key, but an explicit user trigger may create a new job for an already-reviewed SHA; it still coalesces with an identical job already queued or running | Double-clicking re-review costs one review, not two |
| Inline comments | Each finding carries a fingerprint — a hash of repository, PR, head SHA, path, line, category, and normalised title — stored on the `reviewComments` document and embedded invisibly in the posted comment body | Before posting, the worker checks stored fingerprints and, on recovery from a crash, scans the PR's existing bot comments for embedded fingerprints. A finding already posted is skipped, so a retried job completes the set instead of duplicating it. |
| Summary comment | One summary per review run, identified by an embedded run marker; a re-review posts a new summary that references the previous one rather than editing history silently | Readers can follow review evolution across pushes; no comment is ever silently rewritten |
| Changelog draft | Keyed by repository, PR, and head SHA; regeneration overwrites the draft for that SHA | Retries and re-triggers converge on one draft |

Job status follows the fixed lifecycle `queued`, `running`, `succeeded`, `failed`, `dead`. A job that exhausts its retries becomes `dead` and stays visible in the dashboard with its failure reason and a manual requeue action; nothing disappears silently. `failed` is reserved for terminal-but-expected outcomes such as a superseded commit, a deleted repository, or revoked token access, distinguishing "the world changed" from "the system broke".

### 6.8 Retries: exponential backoff with jitter

Retries are classified before they are scheduled. Transient failures — network errors, 5xx responses, provider rate limits — are retried. Permanent failures — 401 or 403 from GitHub indicating revoked access, 404 for a deleted repository, schema-invalid model output after the single repair attempt — are not retried, because retrying them only delays the correct terminal state and burns quota.

| Dependency | Retryable conditions | Attempts | Backoff |
|---|---|---|---|
| GitHub API reads (diff, rules file) | Network error, 5xx, secondary rate limit | 4 | Base 1 second, doubling, full jitter, capped at 30 seconds; a `Retry-After` or rate-limit reset header overrides the computed delay |
| GitHub API writes (comments) | Network error, 5xx, secondary rate limit | 4 | Same schedule; safe to retry because comment posting is idempotent by fingerprint (Section 6.7) |
| LLM provider | Network error, 429, 5xx, timeout at 60 seconds per chunk | 3 per chunk | Base 2 seconds, doubling, full jitter, capped at 60 seconds; provider `Retry-After` honoured. A chunk that exhausts retries degrades the run to partial rather than failing the whole review. |
| MongoDB operations | Transient connection and election errors | Driver-level retry plus 3 application attempts for job claiming | Short base of 200 milliseconds, capped at 5 seconds; the driver is configured for retryable writes |
| Whole job | Worker crash, lock expiry, transient infrastructure failure | 3 executions, tracked by attempt count on the `reviewJobs` document | Requeue delay of 30 seconds, then 2 minutes, then `dead` |

Full jitter — a random delay between zero and the computed backoff — is used throughout so that many jobs failing together during a provider outage do not retry in lockstep and re-create the outage. A simple circuit breaker per external dependency opens after five consecutive failures, pauses new attempts for 60 seconds, and surfaces in the health metrics; queued jobs wait rather than failing, because a provider outage is a delay, not a verdict on the PR. Webhook senders are not retried by this system — GitHub redelivery is handled by deduplication — and the 202 response is only sent after the job is durably stored, so an acknowledged delivery is never lost to an API restart.

### 6.9 Worker reliability: claiming, heartbeat, stale-job recovery, graceful shutdown

Workers claim jobs atomically: a single find-and-update transitions the oldest eligible job from `queued` to `running`, stamps the worker identity, a lock expiry two minutes in the future, and an incremented attempt count. Two workers can therefore never claim the same job, and no separate lock service is needed at this scale. While a job runs, the worker heartbeats every 30 seconds, extending the lock expiry. A recovery sweeper runs every minute and returns any `running` job whose lock has expired to `queued` with its attempt count intact, or to `dead` if attempts are exhausted. This bounds the damage of a crashed or hung worker to roughly two minutes of delay, and because every side effect is idempotent (Section 6.7), re-executing a partially completed job is safe. A hard per-job runtime ceiling of ten minutes kills and requeues pathological jobs so one enormous PR cannot occupy a worker indefinitely; the token budgets of Section 5.4 should make this ceiling unreachable in normal operation.

Graceful shutdown is a defined sequence, identical in spirit for the API and the worker, triggered by SIGTERM or SIGINT from the hosting platform during deploys:

| Step | API process | Worker process |
|---|---|---|
| 1 | Mark readiness as failing so the load balancer stops sending new requests | Stop claiming new jobs |
| 2 | Stop accepting new connections; allow in-flight requests up to 25 seconds to complete | Allow the current job up to 25 seconds to reach a checkpoint; chunk-level progress is already persisted, so a resumed job reuses cached chunk findings |
| 3 | Close the HTTP server | If the job cannot finish, release its lock immediately so another worker reclaims it without waiting for lock expiry |
| 4 | Close the MongoDB connection pool | Close the MongoDB connection pool |
| 5 | Exit with code 0 | Exit with code 0 |

A second signal during shutdown forces immediate exit. The 25-second drain window is set below the platform's kill timeout, which is verified at deploy time; a drain window longer than the platform allows is equivalent to no drain at all. Deploys are therefore safe to perform at any time: queued jobs persist in MongoDB, running jobs are released or recovered, and webhook deliveries arriving during the restart are either accepted by the new instance or redelivered by GitHub and deduplicated.

### 6.10 Scaling path

The architecture scales in stages, each stage adopted when a measured signal demands it rather than pre-emptively. The API is stateless from the start — sessions are JWTs, rate limiting is the only in-process state, and it has a documented migration — so API replicas are a configuration change, not a redesign.

| Stage | Shape | Trigger to adopt | What changes |
|---|---|---|---|
| 1. Launch | One API instance, one worker process, MongoDB-backed job queue with polling | — | Poll interval of two seconds with backoff when idle; indexes below in place from day one |
| 2. Worker replicas | One API, two to four workers | Queue wait time regularly exceeds one minute, or review latency becomes the top user complaint | Nothing structural: atomic claiming and lock expiry already support concurrent workers. Per-repository and per-PR concurrency caps are enforced in the database, so replicas cannot stampede one repository. |
| 3. API replicas | Two or more API instances behind the load balancer | API CPU or connection saturation, or a zero-downtime requirement | Rate-limit store moves to Redis; sticky sessions are not needed because sessions are JWTs |
| 4. BullMQ and Redis | Dedicated queue replacing MongoDB polling | Polling load on MongoDB becomes measurable, or delayed and prioritised jobs are needed (for example, `critical`-only fast re-reviews), or queue depth grows into the thousands | The job document remains the source of truth for status and history; BullMQ becomes the transport. The dedupe key, status lifecycle, and retry ceilings carry over unchanged, so the dashboard and idempotency behaviour are unaffected. |
| 5. Read scaling | MongoDB read preference for analytics, materialised daily aggregates | Analytics queries compete with job claiming for database resources | Dashboard analytics read from aggregates computed nightly rather than scanning `reviewRuns` |

The indexes that make stages 1–3 work are created with the schema, not added after the first slow query: a unique index on delivery ID in `webhookDeliveries`; a compound index on status and creation time in `reviewJobs` for claiming; a unique partial index on the job dedupe key for `queued` and `running` jobs; compound indexes on user and creation time across `repositories`, `reviewRuns`, and `reviewComments` for dashboard lists; and the unique cache-key index on `diffCache`. MongoDB connection pools are sized per process with the total across replicas kept below the cluster's connection limit, which is checked whenever a replica is added — connection exhaustion is the most common way a small system falls over when scaled naively.

### 6.11 Observability: logging, metrics, and alerting

Logs are structured JSON, one event per line, with a correlation ID that follows a review from webhook delivery through job, run, and comment posting. The fields that must never appear in a log line are enumerated as a redaction list applied by the logger itself, not left to developer discipline: GitHub tokens, JWTs, webhook secrets, LLM API keys, raw diff text, redacted secret values, and full request bodies. What is logged is metadata — identifiers, counts, durations, statuses, and error classes — which is sufficient to debug the pipeline without turning the log store into a copy of users' code.

| Signal | Examples | Why it matters |
|---|---|---|
| Golden metrics per job | Queue wait, run duration, chunks planned, cache hit rate, tokens in and out, findings by severity, partial flag and reason | Cost, latency, and quality are visible per review and in aggregate; a falling cache hit rate or rising partial rate is an early warning |
| Dependency metrics | GitHub and LLM request counts, error rates by class, rate-limit headroom, circuit-breaker state | Distinguishes "our bug" from "provider outage" in minutes |
| Security events | Signature verification failures, auth failures, demo-token mutation attempts, rate-limit rejections, secret redactions | A spike in signature failures is either a misconfigured webhook or an attack; either way it should be seen the same day |
| Queue health | Depth by status, oldest queued age, `dead` job count, stale-lock recoveries | The queue is the system's pulse; oldest-queued age is the single best user-facing latency predictor |
| Health endpoints | Liveness (process up) separate from readiness (database reachable, configuration valid, not shutting down) | Load balancers and the platform make correct routing decisions during deploys and outages |

Alerting is threshold-based and deliberately sparse: `dead` jobs above zero for more than 15 minutes, oldest queued job over five minutes, LLM or GitHub error rate over 25 percent for ten minutes, signature failures spiking above baseline, and daily LLM token spend crossing a configured budget line. Each alert links to the dashboard view or log query that explains it. Audit events — repository connected or disconnected, rules changed, token re-authorised, demo token used — are recorded as first-class log events with actor and timestamp, retained longer than operational logs (Section 6.12).

### 6.12 Backup, retention, and data lifecycle

Retention is set per collection according to the data's purpose, enforced by MongoDB TTL indexes where expiry is time-based, so retention does not depend on a cleanup job remembering to run.

| Collection | Retention | Mechanism and reasoning |
|---|---|---|
| `webhookDeliveries` | 30 days | TTL index. Long enough to debug delivery issues and to deduplicate redeliveries; payloads themselves are not stored, only metadata and outcome. |
| `diffCache` | 14 days from creation | TTL index. Matches the useful life of a PR branch; bounds storage. |
| `reviewJobs` | 90 days after reaching a terminal status; `dead` jobs kept until manually resolved or 180 days | TTL on terminal timestamp. Job history explains past reviews without growing unboundedly. |
| `reviewRuns` and `reviewComments` | Retained while the repository is connected, up to 12 months | This is the user's review history and analytics source. On repository disconnect, the owner chooses immediate deletion or retention to the 12-month bound; the GitHub token is wiped immediately either way. |
| `users` and `repositories` | Until account or repository deletion | Deletion cascades: tokens wiped first, then runs, comments, jobs, and cache entries for the repository. Deletion is verified by a follow-up count query, not assumed. |
| Audit events | 12 months | Security and support investigations need a longer memory than operational logs, which are retained 30 days. |

Backups use the managed MongoDB provider's automated snapshots with point-in-time recovery where available, retained for at least seven days, with encryption at rest provided by the platform. A backup that has never been restored is a hypothesis, so a restore into a scratch environment is rehearsed quarterly and after any schema migration, and the rehearsal result is recorded. Schema migrations are backward-compatible by rule — new fields are optional, renames are done as add-then-backfill-then-remove across deploys — because the API and worker deploy separately and will briefly run different versions against the same database.

### 6.13 Dependency and deployment security checklist

The pre-deployment checklist from the security-review skill is applied as a release gate, automated in CI wherever possible:

| Check | Enforcement |
|---|---|
| No hardcoded secrets; all secrets in the platform secret store; `.env` git-ignored | Secret scanning in CI and on the repository; startup environment validation (Section 6.4) |
| All inputs schema-validated; whitelist rather than blacklist validation | Zod schemas on every route; tests asserting rejection of malformed and operator-injection payloads |
| Parameterised data access only | Mongoose models exclusively; no string-built queries anywhere in the codebase |
| Authentication and authorisation on every sensitive route | Route-level auth middleware plus ownership-scoped queries; tests asserting cross-user access returns 404 and demo-token mutations return 403 |
| XSS and output sanitisation | React's default escaping in the dashboard, no raw-HTML rendering of finding text, comment sanitisation before posting (Section 5.9), strict API CSP (Section 6.5) |
| CSRF defence | SameSite cookie plus origin checks on mutations (Section 6.3), tested with cross-origin request simulations |
| Rate limiting on all route classes | Section 6.6 table implemented as configuration; tests asserting 429 behaviour per class |
| HTTPS everywhere; security headers present | Platform TLS termination, HSTS, Helmet configuration snapshot-tested |
| No sensitive data in logs or error responses | Logger redaction list; error-envelope tests asserting no stack traces or internal messages leak |
| Dependencies audited and pinned | Lockfile committed, clean-install in CI, automated dependency update pull requests, vulnerability audit as a CI gate with a documented exception process |
| Webhook and idempotency behaviour | Tests for signature failure, duplicate delivery, duplicate job, and duplicate comment suppression run against recorded payload fixtures |

### 6.14 Residual risks and explicit non-goals

Three residual risks are accepted and documented rather than engineered away at this scale. First, the LLM provider sees redacted diff content; redaction removes credentials but not proprietary code, so connecting a repository implies trusting the configured provider's data-handling terms, which the dashboard states plainly at connect time. Second, per-file chunking cannot catch cross-file architectural issues reliably; the summary synthesis mitigates but does not eliminate this, and the summary wording does not claim otherwise. Third, a determined prompt injection may still produce a misleading but schema-valid finding; the layered defence bounds this to a wrong comment that a human can dismiss, never to an action, a disclosure, or a suppressed security category. Explicit non-goals for this version are auto-merging or approving PRs, executing code from the diff in any form, and reviewing repositories the connecting user cannot themselves access — the bot's authority never exceeds the authority of the user who connected it.

---

## 7. Phased Implementation Roadmap

The build proceeds in five phases, each ending in a verifiable state rather than a percentage. The ordering is deliberate: the workspace and server core exist before any feature depends on them; authentication and the GitHub client land before webhooks need credentials; the asynchronous review engine is proven end-to-end before the dashboard is built on top of its data; and audit, tests, and split deployment harden a system that already works. Each phase records its significant decisions as ADRs in `docs/adr/` as they are made, keeping the index current. Deployment follows ECC deployment-patterns conventions throughout: health and readiness probes gate traffic, each half deploys and rolls back independently, and no phase requires a big-bang release.

### Phase 1 — Workspace & Express/DB Core

**Scope.** The monorepo skeleton and a running, empty-but-correct server. Root workspace configuration, shared strict TypeScript settings, Windows-safe orchestration scripts, the Express application with its middleware chain, Zod-validated environment loading, Mongoose connection to MongoDB Atlas, the seven canonical collection models with their indexes, health/readiness endpoints, structured logging, central error handling, CI running typecheck/lint/test/build for both packages, and the ADR index with the first decision records.

**Deliverables.**

- Root workspace with `client/` and `server/` packages; one install provisions both.
- Express app mounted under `/api/v1` with validation, error-handling, rate-limit, and raw-body middleware in place.
- Environment validation that fails fast with a readable report when any canonical variable is missing or malformed.
- Mongoose models for `users`, `repositories`, `reviewJobs`, `reviewRuns`, `reviewComments`, `diffCache`, and `webhookDeliveries`, with unique indexes for delivery deduplication and cache keys, plus an explicit index-creation script.
- Health and readiness endpoints suitable for platform probes.
- CI workflow green on both packages; ADR index and template in `docs/adr/`.

**Exit criteria.**

- [ ] Fresh clone on Windows: single root install, then root dev script starts the server with no Unix-only commands.
- [ ] Server refuses to boot with a missing or invalid environment variable and names the offending variable.
- [ ] Readiness endpoint reports database connectivity truthfully (fails when Atlas is unreachable, passes when connected).
- [ ] All seven collections and their indexes exist in Atlas after running the index script.
- [ ] TypeScript strict typecheck, lint, and the placeholder test suites pass in CI for both packages.
- [ ] ADR index lists at least the queue, session, and split-deployment decisions with statuses.

**Risks.** Workspace tooling friction on Windows (path lengths, line endings, script shell assumptions) — mitigated by Windows-safe scripts from day one and CI on Linux proving portability both ways. Over-modelling collections before the engine exists — mitigated by modelling only fields the blueprint already commits to and letting later phases extend additively.

### Phase 2 — Auth, GitHub Client & Repository APIs

**Scope.** Identity and repository connection. GitHub OAuth start/callback with state verification, user upsert, encrypted token storage, JWT issuance as an HttpOnly SameSite cookie, session and logout endpoints, the GitHub client service (profile, repository listing, webhook registration/removal), and repository APIs for listing, connecting, enabling, and disabling — all Zod-validated and ownership-scoped.

**Deliverables.**

- OAuth flow completing end-to-end against a real GitHub OAuth app, redirecting to `CLIENT_URL` with the session cookie set.
- GitHub access tokens encrypted at rest with `TOKEN_ENCRYPTION_KEY`; plaintext tokens absent from database, responses, and logs.
- Repository list reflecting the user's GitHub repositories merged with local connection state.
- Enable/disable toggling that registers and removes the GitHub webhook and persists the webhook ID.
- Auth middleware rejecting unauthenticated and cross-user access on every protected route.

**Exit criteria.**

- [ ] A new user can sign in with GitHub, land back on the client authenticated, and sign out, with the cookie HttpOnly and SameSite throughout.
- [ ] Tampered OAuth state is rejected; replaying a callback code fails.
- [ ] Database inspection shows only encrypted token material for `users`.
- [ ] Enabling a repository creates a visible webhook in that repository's GitHub settings; disabling removes it.
- [ ] User A cannot read or mutate user B's repositories through any endpoint (verified by integration tests).

**Risks.** OAuth scope creep or under-scoping — mitigated by requesting the minimal scopes and verifying webhook registration and comment posting permissions early, since discovering a missing scope in Phase 3 would force re-consent. Token-handling mistakes — mitigated by confining decryption to the GitHub client service and auditing logs before the phase closes.

### Phase 3 — Webhooks, Async Worker & AI Engine

**Scope.** The product's core loop. The webhook receiver (signature verification, delivery recording, deduplication, event filtering, enqueue, 202), the queue interface with its Mongo-backed implementation (atomic claim, lease, heartbeat, retry with backoff, dead-letter), the worker pipeline (diff fetch, parse and filter, `.reviewrules`, SHA-256 `diffCache` lookup, LLM adapter call, Zod-validated structured findings, persistence, idempotent posting of summary, inline comments, and changelog), and the three provider adapters behind the single contract.

**Deliverables.**

- Webhook endpoint handling pull request opened/synchronize/reopened and push events, ignoring everything else safely.
- Queue interface plus Mongo implementation, with the BullMQ swap path documented in its ADR.
- Diff parser/filter excluding binary, lockfile, minified, and generated content, with per-file and per-review size budgets.
- `.reviewrules` support with graceful degradation on invalid files.
- LLM adapter with Gemini, Anthropic, and OpenAI implementations selectable purely by `LLM_PROVIDER`, `LLM_API_KEY`, and `LLM_MODEL`.
- Worker posting summary comment, inline comments, and changelog to real pull requests, idempotently across retries.

**Exit criteria.**

- [ ] Opening a PR on a connected repository produces a posted summary and inline comments without any manual step.
- [ ] Webhook acknowledgement returns 202 fast and independent of LLM latency (verified with an artificially slow provider stub).
- [ ] Redelivering the same webhook delivery creates no second job and no duplicate comments.
- [ ] Pushing an identical diff a second time is served from `diffCache` with no LLM call, proven by provider-call counting.
- [ ] A diff containing lockfiles, binaries, and minified assets sends none of them to the LLM (verified from the assembled prompt fixture).
- [ ] Killing the worker mid-review results in lease expiry, reclaim, and exactly one posted review.
- [ ] Switching `LLM_PROVIDER` between at least two providers requires no code change and yields schema-valid findings from each.
- [ ] Malformed LLM output never reaches GitHub; the job fails recorded and visibly after bounded retries.

**Risks.** LLM output instability — mitigated by structured-output enforcement, Zod validation at the boundary, and bounded repair retries. GitHub API rate limits and secondary limits on comment posting — mitigated by batching inline comments into a single review submission and backing off on rate-limit responses. Runaway cost on huge diffs — mitigated by filter rules, size budgets, and the diff cache. Queue correctness under concurrency — mitigated by atomic claim operations and unique indexes rather than application-level locking.

### Phase 4 — React Dashboard & Demo Seeder

**Scope.** The human surface. The full SPA: landing page with demo entry, authenticated shell, repository management, review history with severity filtering, review detail, annotated diff viewer, and Recharts analytics — built with React Router, TanStack Query, Tailwind, and shadcn/ui following composition and compound-component patterns, with route-level code splitting. Plus the demo seeder and read-only demo token so the entire dashboard is explorable without a GitHub account.

**Deliverables.**

- All routes from the folder structure, lazy-loaded, with loading, empty, and error states for every data surface.
- Repository management UI wired to the Phase 2 APIs (connect, enable, disable) with optimistic-feeling query invalidation.
- Review history with severity filtering and pagination; detail view with summary, changelog, and findings.
- Diff viewer rendering hunks with inline annotation markers anchored to the exact file and line of each finding.
- Analytics page charting review volume, severity distribution, latency, and cache hit rate from the analytics API.
- Idempotent demo seeder producing a realistic seeded dataset, and demo sessions that are read-only end-to-end.

**Exit criteria.**

- [ ] A signed-in user can connect a repository, watch a new review appear in history after a PR event, filter by severity, and open the annotated diff at the correct lines.
- [ ] A visitor with no account can enter demo mode and reach every dashboard surface populated with seeded data, and every mutation attempt is rejected.
- [ ] Demo data and real user data are provably isolated in both directions (integration-tested).
- [ ] Analytics charts render from live API data for both real and demo sessions, including empty-state handling for a brand-new user.
- [ ] Client typecheck (strict), lint, and component tests pass; initial bundle excludes diff-viewer and analytics code until those routes load.
- [ ] The dashboard is usable at mobile and desktop widths with keyboard-navigable interactive elements.

**Risks.** Diff-viewer performance on very large diffs — mitigated by the server-side size budgets from Phase 3 and by rendering hunks incrementally rather than as one monolithic tree. Query-cache staleness making new reviews seem missing — mitigated by deliberate invalidation keys and refetch-on-focus for history surfaces. Demo data drifting from real shapes — mitigated by seeding through the same models and validators as production writes.

### Phase 5 — Audit, Tests & Split Deployment

**Scope.** Production hardening and release. A security and correctness audit (auth, token handling, webhook verification, input validation coverage, dependency review), completion of unit and integration test coverage for the critical paths, production configuration for both halves, split deployment with independent rollback, observability basics, and final documentation.

**Deliverables.**

- Audit pass over session handling, encrypted-token lifecycle, webhook signature verification, ownership scoping, and Zod coverage at every boundary, with findings fixed or recorded as ADRs.
- Test suites covering the diff filter, `.reviewrules`, queue claim/retry/lease behaviour, webhook deduplication, LLM output validation, auth boundaries, and demo isolation.
- Client deployed to Vercel or Netlify as a static build; server and worker deployed to Render, Railway, or Fly.io with health/readiness probes wired to the platform.
- Production environment configuration using exactly the canonical variables, with `CLIENT_URL` and CORS aligned to the deployed client origin and the GitHub OAuth app and webhooks pointing at the production server.
- Rollback procedure per half, verified by actually rolling back once in a staging-like pass.
- README and architecture documentation updated to describe the system as built, ADR index complete.

**Exit criteria.**

- [ ] Production sign-in, repository connection, PR review posting, dashboard, and demo mode all work on the deployed URLs.
- [ ] CI is green and required before merge; deploy workflows publish each half independently on merge to the main branch.
- [ ] Rolling back the client alone, and the server alone, each leave the system functional.
- [ ] No secret appears in the client bundle, repository history, or production logs (verified by search).
- [ ] A forced worker failure in production configuration recovers via lease expiry without duplicate comments.
- [ ] Full test suite passes from a clean checkout on Windows and in Linux CI with identical commands.

**Risks.** Cross-origin cookie behaviour between the split client and server domains — mitigated by deciding the cookie and CORS configuration against the real deployed origins early in the phase, not after launch. Platform cold starts delaying webhook acknowledgement — mitigated by the receiver's minimal work and, if needed, a host tier or keep-alive arrangement that keeps the receiver warm. Configuration drift between environments — mitigated by the single canonical variable list, Zod boot validation, and `.env.example` parity checks.
