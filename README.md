# Automated GitHub Repo & PR Reviewer Bot

Production-grade MERN (MongoDB, Express, React, Node) app in strict TypeScript.
GitHub OAuth + webhooks → durable Mongo-backed job queue → LLM review engine
(Gemini / Anthropic / OpenAI) → summary + inline PR comments, with a React
dashboard and one-click read-only Demo Mode. Full design: `ARCHITECTURE.md`.

## Quick start (Windows / macOS / Linux)

```bat
npm install
copy server\.env.example server\.env
copy client\.env.example client\.env
npm run dev
```

- Client: http://localhost:5173 · API: http://localhost:5000/api/health
- **Demo Mode works with zero keys**: click "Try Demo Workspace". If MongoDB
  is not configured, the client falls back to a bundled seeded dataset;
  production paths always use the real API.

## Live mode — fill `server/.env`

| Variable | Where to get it |
|---|---|
| `MONGODB_URI` | MongoDB Atlas → Connect → Drivers |
| `JWT_SECRET` | Any random 32+ char string |
| `TOKEN_ENCRYPTION_KEY` | Base64 32-byte key: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"` |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | GitHub → Settings → Developer settings → OAuth Apps. Callback URL: `http://localhost:5000/api/auth/github/callback` |
| `GITHUB_WEBHOOK_SECRET` | Any random string; used when creating repo webhooks |
| `PUBLIC_API_URL` | Public URL of the server (webhooks need it reachable; use a tunnel locally) |
| `LLM_PROVIDER` / `LLM_API_KEY` / `LLM_MODEL` | `gemini` / `anthropic` / `openai` + key + model name |

Then seed demo data into Mongo (optional, idempotent): `npm run seed:demo`

## Scripts

| Command | What |
|---|---|
| `npm run dev` | Client + server together (concurrently) |
| `npm run build` | Build server (`tsc`) + client (`vite build`) |
| `npm run typecheck` | `tsc --noEmit` in both workspaces |
| `npm test` | Server unit tests (vitest) |
| `npm start` | Run built server |

## Deployment (split)

- `client/` → Vercel / Netlify, env `VITE_API_BASE_URL=https://your-api.example.com`
- `server/` → Render / Railway / Fly.io, env from the table above, plus
  `CLIENT_URL=https://your-client.example.com`, `COOKIE_SAMESITE=none`
  (cross-origin cookies), `NODE_ENV=production`.
