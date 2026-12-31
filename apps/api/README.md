# @quantz/api

Self-hostable Quantz backend: accounts, workspaces, secrets, usage, checkpoints, worker pairing, the WebSocket worker relay and the stateless provider proxy for Vercel.

## Run locally

```bash
# from the repository root
QUANTZ_API_SECRET="$(openssl rand -hex 32)" \
QUANTZ_DEV_EMAIL=true \
npm run dev -w @quantz/api
```

The server listens on `http://localhost:8787` (override with `PORT` / `HOST`) and stores data in `./data/quantz.sqlite` (override with `QUANTZ_API_DATA_DIR`). Requires Node.js 22.5 or newer (it uses the built-in `node:sqlite`).

## Environment

| Variable | Purpose |
| --- | --- |
| `QUANTZ_API_SECRET` | Signs device/secret material. Required in production. Without it an ephemeral secret is generated and data does not survive restarts. |
| `QUANTZ_API_DATA_DIR` | SQLite data directory. Default `./data`. |
| `QUANTZ_ALLOWED_ORIGINS` | Comma-separated browser origins, or `*` (default). |
| `QUANTZ_PUBLIC_URL` | Public base URL used for OAuth callbacks and email links. |
| `QUANTZ_DEV_EMAIL` | When no Resend key is configured, return verification/reset codes in API responses (`true`, default). Set to `false` in production with `RESEND_API_KEY`. |
| `RESEND_API_KEY`, `QUANTZ_EMAIL_FROM` | Transactional email through Resend. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Enables "Sign in with GitHub" (`/v1/auth/github/start`). |
| `PORT`, `HOST` | Listen address. |

## Endpoints

- `GET /health`
- Auth: `POST /v1/auth/register`, `/v1/auth/login`, `/v1/auth/logout`, `/v1/auth/verify`, `/v1/auth/password/forgot`, `/v1/auth/password/reset`; `GET /v1/auth/me`, `/v1/auth/export`; `PATCH /v1/auth/profile`; `DELETE /v1/auth/account`; `GET /v1/auth/github/start`, `/v1/auth/github/callback`.
- Workspaces: `GET/POST /v1/workspaces`; `GET/PATCH/DELETE /v1/workspaces/:id`; members `GET/POST /v1/workspaces/:id/members`, `DELETE /v1/workspaces/:id/members/:userId`.
- Projects: `GET/POST /v1/workspaces/:id/projects`; `PATCH/DELETE /v1/projects/:id`.
- Conversations: `GET/POST /v1/conversations`; `GET/PUT/DELETE /v1/conversations/:id`.
- Settings: `GET/PUT /v1/settings`.
- Encrypted BYOK vault (ciphertext only): `GET/PUT /v1/vault`.
- Secrets: `GET/POST /v1/workspaces/:id/secrets`; `POST /v1/secrets/:id/reveal`; `PATCH/DELETE /v1/secrets/:id`; `GET /v1/workspaces/:id/secrets/audit`.
- Workers: `POST /v1/workers/pairing`; `POST /v1/workers/enroll`; `GET /v1/workers`; `PATCH/DELETE /v1/workers/:id`; `POST /v1/workers/:id/heartbeat`; `GET /v1/relay/status`.
- Usage: `POST/GET /v1/usage`.
- Checkpoints: `GET/POST /v1/checkpoints`; `GET/DELETE /v1/checkpoints/:id`.
- Worker relay: WebSocket `ws(s)://host/relay?role=worker&deviceId=…&token=<device token>` and `?role=client&deviceId=…&token=<session token>`.

Secret values are encrypted at rest with AES-256-GCM. List endpoints never return raw secret values; reveals are written to the workspace audit log. BYOK vault items are encrypted on the client before they reach the API.

## Worker pairing flow

1. An authenticated member calls `POST /v1/workers/pairing { workspaceId, name }` and receives an 8-character code that expires after 10 minutes.
2. The worker calls `POST /v1/workers/enroll { code, name, info }` once and receives `{ deviceId, token }`. Only the token hash is stored.
3. The worker opens `…/relay?role=worker&deviceId=…&token=…`. Editors open `…/relay?role=client&deviceId=…&token=<session token>`. The relay forwards JSON frames unchanged.
4. Requests sent while the worker is offline receive `{ ok: false, error: { code: "worker_offline" } }`. Revoking a device closes the worker socket and notifies connected editors.

## Vercel stateless proxy

`apps/api/vercel/api/proxy.js` and `health.js` are standalone CommonJS Node functions. Deploy them as the `api/` folder of a Vercel project. `POST /api/proxy` accepts `{ url, method?, headers?, body? }`, forwards only to an allowlist of provider hosts over HTTPS, streams the upstream response (including SSE), and never stores or logs headers or bodies. Local worker endpoints such as `localhost:11434` are intentionally not proxied; browsers talk to them directly.

## Tests

```bash
npx vitest run apps/api
npx tsc --noEmit -p apps/api
```
