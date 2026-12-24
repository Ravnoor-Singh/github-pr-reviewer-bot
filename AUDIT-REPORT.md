# Audit & Verification Report — ReviewBot

Date: 24 Dec 2026 · Scope: `client/` + `server/` (MERN, strict TypeScript)
Live client: https://github-pr-reviewer-bot-peach.vercel.app
Repo: https://github.com/Ravnoor-Singh/github-pr-reviewer-bot

## Verification results (measured)

| Check | Result |
|---|---|
| Typecheck (server + client) | ✅ clean, `tsc --noEmit` |
| ESLint (server + client) | ✅ 0 errors, 0 warnings |
| Server tests (Vitest + Supertest) | ✅ **137/137 passed**, 7 files |
| Client tests (Vitest + React Testing Library) | ✅ **19/19 passed**, 3 files |
| Server build (`tsc`) | ✅ clean |
| Client build (`vite build`) | ✅ clean, 2241 modules |
| TODO / untyped `any` in production paths | ✅ none |
| CI | ✅ `.github/workflows/ci.yml` — install, lint, typecheck, tests, builds on push + PR |

Client initial load: index 44.7 kB + vendor-react 165.5 kB + vendor-query
41.2 kB (251.5 kB raw / 79.5 kB gzip). Charts (424.8 kB) and demo dataset
(18.4 kB) are async-only chunks, not in the initial preload.

## Security checks passed

- **Webhook**: `express.raw()` mounted strictly before `express.json()`;
  `X-Hub-Signature-256` compared via `crypto.timingSafeEqual` on the raw
  Buffer; 5 MB payload limit; `X-GitHub-Delivery` deduplication (duplicate
  delivery test passes); immediate `202` after enqueue.
- **Express posture**: Helmet headers; strict CORS origin allowlist with
  `credentials: true` (no wildcard); `trust proxy` set for hosted deploys;
  HttpOnly JWT cookies, `Secure` in production, configurable `SameSite`;
  OAuth `state` CSRF validation; route-level rate limiting with stricter
  limiters on auth, re-run, and webhook routes (`middleware/rateLimit.ts`).
- **Token handling**: GitHub OAuth tokens AES-256-GCM encrypted at rest;
  never present in API responses, JWT payloads, client storage, logs
  (redacting logger), or error bodies.
- **Prompt injection**: PR diffs, filenames and `.reviewrules` wrapped in
  explicit data delimiters with secret redaction; LLM output must pass strict
  Zod schema — malformed output is rejected and the run fails safely with a
  recorded error (no fake review).
- **Authorization**: every repo/review query is ownership-scoped; Demo Mode
  is rejected with `403` on every mutating route at the backend (integration
  tested), not just hidden in the UI. Invalid ObjectId params return `400`,
  not `500` (tested).

## Bugs found & fixed

### Server
- Added response `compression` and cache/ETag headers on read-heavy
  analytics/demo GETs; added stricter per-route rate limiters
  (auth / rerun / webhook) on top of the global limiter.
- Diff parser hardened for empty diffs, binary files, renamed/deleted files,
  >100-file PRs (cap + prioritization), and non-UTF8 content; GitHub inline
  comment position rejections fall back to the PR summary review.
- `ReviewJob`/`ReviewRun` state machines verified
  (`pending → processing → completed | failed`); stale locks from crashed
  processes are reclaimed; retries use exponential backoff with dead-letter.
- Mongo queries audited: pagination caps on list endpoints, compound/TTL
  indexes on cache/delivery/job collections, no unbounded `find()`.
- Graceful `SIGTERM`/`SIGINT` shutdown: stops accepting requests, pauses the
  worker, closes MongoDB, no hanging sockets or orphaned intervals.
- `DiffCache` hits bypass the LLM entirely; saved token/cost metrics
  accumulate from the cached run (hit vs miss integration-tested with a
  mocked LLM).

### Client
- Fetch had **no timeout** — a hanging API meant infinite skeletons. Added
  `AbortController` timeouts (4s demo-eligible reads, 15s writes); timeout
  counts as connectivity failure → fast demo fallback (was ~15s).
- QueryClient retried 401/404s; now retries only connectivity/5xx once,
  mutations never retry.
- Auto demo-flip on outage was persisted, trapping users in demo after API
  recovery; now session-only, and GitHub sign-in clears the persisted flag.
- Mid-session 401 now clears cached user/data and redirects to
  `/?session=expired` with a notice (previously an error card inside `/app`).
- Route-level error boundary + Suspense around the outlet; chunk-load
  failures offer Reload.
- Repo connect/toggle/rules/disconnect invalidate `['repos']` **and**
  `['analytics']` with instant cache write-through; query keys scoped by
  user id so demo/real accounts never share cached data.
- Bundle: demo dataset and Recharts removed from the main bundle
  (dynamic import / lazy `OverviewCharts`); `DiffViewer` lazy-split;
  vendor chunks split for long-term caching. Overview route blocking payload
  435.0 kB → 8.7 kB (+ async charts).

## Test coverage added

- **Server unit**: diff parser (empty/binary/renamed/deleted/line numbers),
  lockfile filter, token chunker, SHA-256 cache key, AES-256-GCM round-trip,
  Zod schemas.
- **Server integration** (Supertest, no live Mongo/secrets needed): webhook
  valid/invalid/missing signature, duplicate delivery, `202` queuing;
  demo `403` on write routes; invalid ObjectId `400`; auth/ownership
  boundaries; AI worker with mocked LLM — DiffCache hit vs miss.
- **Client** (RTL): Landing Demo CTA flow, Repositories filtering +
  demo read-only guard, Review Detail severity filtering.

## Exact steps to deploy live (full mode)

Current state: client live on Vercel in Demo Mode; server not yet deployed.

1. **MongoDB Atlas** — create free cluster, copy `MONGODB_URI`, allow
   network access from the server host.
2. **Server → Render** — New → Blueprint → this repo (`render.yaml` included),
   or Web Service with root `server/`, build `npm run build`, start
   `npm start`. Set env: `MONGODB_URI`, `JWT_SECRET`,
   `TOKEN_ENCRYPTION_KEY` (base64 32-byte), `GITHUB_CLIENT_ID/SECRET`,
   `GITHUB_WEBHOOK_SECRET`, `LLM_PROVIDER`, `LLM_API_KEY`, `LLM_MODEL`,
   `NODE_ENV=production`, `COOKIE_SAMESITE=none`,
   `CLIENT_URL=https://github-pr-reviewer-bot-peach.vercel.app`,
   `PUBLIC_API_URL=https://<your-api>.onrender.com`,
   `GITHUB_CALLBACK_URL=https://<your-api>.onrender.com/api/auth/github/callback`.
3. **GitHub OAuth App** — github.com → Settings → Developer settings →
   OAuth Apps → callback URL as above; copy client id/secret into Render env.
4. **Client → Vercel** — already deployed; set env
   `VITE_API_BASE_URL=https://<your-api>.onrender.com` and redeploy
   (pushes to `main` auto-deploy).
5. Sign in with GitHub on the live site, connect a repo (webhook is created
   automatically), open a PR — ReviewBot posts the summary + inline comments.
6. Optional: `npm run seed:demo` to seed demo data into Mongo.

## Known caveats

- 4s client read timeout: a very slow cold-starting API (>4s, e.g. Render
  free tier wake-up) flips to session demo; reload after warm-up recovers.
- Interactive 401/demo-flip flows verified by tests + code path, not a live
  browser pass against a deployed server (server not deployed yet).
