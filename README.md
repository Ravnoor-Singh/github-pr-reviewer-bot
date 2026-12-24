# ReviewBot — Automated GitHub Repo & PR Reviewer Bot

**Live demo:** https://github-pr-reviewer-bot-peach.vercel.app (one-click Demo Mode, no sign-in)
**Stack:** MongoDB · Express · React · Node.js · TypeScript (strict) · Vite · TanStack Query · Tailwind CSS · Recharts

## Problem

Code review is the bottleneck in every team: PRs wait hours for a first pass, and
the easy-to-miss issues — hardcoded secrets, missing auth checks, N+1 queries,
unsafe input handling — slip through when reviewers are rushed. ReviewBot gives
every pull request an instant, structured first review: it reads the diff, flags
security and correctness issues inline with suggested fixes, scores the risk,
and drafts the changelog — before a human ever opens the PR.

## Engineering highlights

- **Durable async worker** — webhooks are verified, deduplicated, queued in
  MongoDB and answered with `202 Accepted` in milliseconds; a worker atomically
  claims jobs (`findOneAndUpdate`), recovers stale locks after crashes, and
  retries transient failures with exponential backoff. No Redis required.
- **SHA-256 diff cache** — the filtered diff + active rules are hashed; unchanged
  code never hits the LLM twice. Cache hits accumulate saved-token/cost metrics
  shown on the analytics dashboard.
- **Raw-body HMAC security** — `POST /api/webhooks/github` mounts
  `express.raw()` strictly before `express.json()`, verifies
  `X-Hub-Signature-256` with `crypto.timingSafeEqual` on the raw Buffer, enforces
  payload limits, and deduplicates `X-GitHub-Delivery` replays.
- **Prompt-injection defense** — untrusted PR diffs, filenames and
  `.reviewrules` are wrapped in explicit data delimiters with secret redaction;
  LLM output must pass a strict Zod schema or the run fails safely.
- **Token encryption** — GitHub OAuth tokens are AES-256-GCM encrypted at rest
  and never appear in JWTs, API responses, or logs (logger redacts secrets).
- **Demo Mode** — deterministic seeded dataset, read-only enforced on the
  backend (`403` on every mutating route), so recruiters can explore the full
  dashboard without GitHub OAuth.
- **Provider-agnostic LLM layer** — Gemini / Anthropic / OpenAI via env config,
  strict structured JSON output, `AbortController` timeouts on all outbound calls.

## Architecture

```mermaid
flowchart LR
    GH[GitHub<br/>OAuth + Webhooks] -->|pull_request / push| WH[Express API<br/>raw-body HMAC verify]
    WH -->|dedupe + enqueue + 202| Q[(MongoDB<br/>ReviewJob queue)]
    Q --> W[Async Worker<br/>atomic claim + retries]
    W --> DP[Diff Parser<br/>filter + chunk]
    DP --> C{DiffCache<br/>SHA-256 hit?}
    C -->|hit| R[ReviewRun + Comments]
    C -->|miss| LLM[LLM Adapter<br/>Gemini/Anthropic/OpenAI]
    LLM --> R
    R -->|summary + inline comments| GH
    R --> DB[(MongoDB Atlas)]
    UI[React Dashboard<br/>Vite + TanStack Query] -->|REST + JWT cookie| WH
    UI --> DB
```

Full design: [`ARCHITECTURE.md`](ARCHITECTURE.md) · Audit results: [`AUDIT-REPORT.md`](AUDIT-REPORT.md)

## Local setup (Windows / macOS / Linux)

```bat
npm install
copy server\.env.example server\.env
copy client\.env.example client\.env
npm run dev
```

- Client: http://localhost:5173 · API health: http://localhost:5000/api/health
- **Demo Mode works with zero keys** — click "Try the live demo". Without
  MongoDB the client falls back to a bundled seeded dataset; production paths
  always use the real API.
- Optional demo seed into Mongo (deterministic, idempotent): `npm run seed:demo`

### Webhook tunneling (local live mode)

GitHub must reach your server. Expose port 5000 with either:

```bat
npx smee-client --url https://smee.io/YOUR_CHANNEL --target http://localhost:5000/api/webhooks/github
:: or
ngrok http 5000
```

Set `PUBLIC_API_URL` in `server/.env` to the tunnel URL, then connect a repo
from the dashboard — the webhook is created automatically.

## Example `.reviewrules`

Drop this file in a connected repo's root to steer reviews (falls back to
dashboard-configured rules, then built-in defaults):

```text
# .reviewrules
Tone: direct and concise. Focus on security first, then correctness.
- Flag any hardcoded secret, token, or password as critical.
- All Express routes must validate input with Zod.
- No raw SQL / string-built Mongo queries.
- Prefer async/await; flag unhandled promise rejections.
- Ignore style nits in test files.
```

## Environment variables

### Server (`server/.env`)

| Variable | Purpose |
|---|---|
| `NODE_ENV` | `development` / `production` |
| `PORT` | API port (default 5000) |
| `CLIENT_URL` | Allowed CORS origin (client URL) |
| `MONGODB_URI` | MongoDB Atlas connection string |
| `JWT_SECRET` | Random 32+ char string for session JWTs |
| `TOKEN_ENCRYPTION_KEY` | Base64 32-byte AES-256-GCM key |
| `COOKIE_SAMESITE` | `lax` (production is same-origin via the Vercel `/api` proxy; `none` only for legacy direct cross-site) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub OAuth App credentials |
| `GITHUB_CALLBACK_URL` | `https://your-client.vercel.app/api/auth/github/callback` (through the proxy, so the session cookie lands on the client domain) |
| `GITHUB_WEBHOOK_SECRET` | Secret used to verify webhook HMAC |
| `PUBLIC_API_URL` | Public server URL (webhook target) |
| `LLM_PROVIDER` | `gemini` / `anthropic` / `openai` |
| `LLM_API_KEY` | Provider API key |
| `LLM_MODEL` | Model name, e.g. `gemini-3.5-flash-lite` |
| `LLM_FALLBACK_MODEL` | Model tried on 404/503 from the primary, e.g. `gemini-3.8-flash` |

Generate the encryption key:
`node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`

### Client (`client/.env`)

| Variable | Purpose |
|---|---|
| `VITE_API_BASE_URL` | Local-dev API base URL only; production builds ignore it and call `/api/*` same-origin (Vercel rewrite proxy) |

## Scripts

| Command | What |
|---|---|
| `npm run dev` | Client + server together (concurrently) |
| `npm run build` | Build server (`tsc`) + client (`vite build`) |
| `npm run typecheck` | `tsc --noEmit` in both workspaces |
| `npm run lint` | ESLint in both workspaces |
| `npm test` | Server + client test suites (Vitest) |
| `npm run seed:demo` | Seed demo data into MongoDB |
| `npm start` | Run built server |

## Deployment (split)

1. **Database** — MongoDB Atlas free cluster → copy `MONGODB_URI`, allow
   network access from your server host.
2. **Server → Render / Railway** — root `server/`, build `npm run build`,
   start `npm start` (a `render.yaml` blueprint is included). Set all server
   env vars, `NODE_ENV=production`, `COOKIE_SAMESITE=lax`,
   `CLIENT_URL=https://your-client.vercel.app`,
   `GITHUB_CALLBACK_URL=https://your-client.vercel.app/api/auth/github/callback`,
   `PUBLIC_API_URL=https://your-api.onrender.com` (webhooks stay direct).
3. **Client → Vercel** — import the repo, Root Directory `client`.
   `client/vercel.json` rewrites `/api/*` to the Render API (same-origin
   proxy — this is what keeps the session cookie first-party; direct
   cross-site calls to onrender.com lose the cookie in Chrome) plus the SPA
   rewrite. No `VITE_API_BASE_URL` needed in production.
4. **GitHub OAuth App** — callback URL
   `https://your-client.vercel.app/api/auth/github/callback` (the proxied
   URL, not the Render URL).
5. Connect a repo from the dashboard; webhooks are created automatically.

## Security notes

Helmet headers, strict CORS allowlist with credentials, route-level rate
limiting (stricter on auth/rerun/webhook), OAuth `state` CSRF validation,
HttpOnly JWT cookies, ownership checks on every repo/review query, invalid
ObjectIds return `400`, graceful `SIGTERM`/`SIGINT` shutdown. See
[`AUDIT-REPORT.md`](AUDIT-REPORT.md) for the full audit.
