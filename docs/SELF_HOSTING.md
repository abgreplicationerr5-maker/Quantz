# Self-hosting Quantz

You can run Quantz without any Quantz-hosted service. The pieces are:

- **Quantz API** (`apps/api`) — accounts, workspaces, secrets, usage, checkpoints, worker pairing, the WebSocket relay and a REST API. Stores data in SQLite.
- **Quantz worker** (`apps/worker`) — runs on each machine that executes code; connects to the API relay (or serves directly).
- **Stateless proxy** (`apps/api/vercel/api/proxy.js`) — optional; needed only if browser users will use `API Key Mode` with providers that block browser CORS.
- **Website and web IDE** — static builds; point them at your API and proxy.

The hosted setup in this repository uses Supabase for accounts and sync; see [CLOUD.md](CLOUD.md). The self-hosted API is an alternative that keeps all account data in your own SQLite file.

## Requirements

- A Linux host (or macOS for development) with Node.js 22.5 or newer for the API, or Docker.
- A public HTTPS hostname if workers connect through the relay from other networks (for example `api.example.com`). The relay uses WebSockets, so the reverse proxy must forward `Upgrade` and `Connection` headers.
- The worker binary on each execution machine.

## Environment variables (API)

| Variable | Required | Purpose |
| --- | --- | --- |
| `QUANTZ_API_SECRET` | Production | Signs session and device material and derives the key for secrets at rest. Use at least 32 random bytes, for example `openssl rand -hex 32`. Without it the API generates an ephemeral secret. |
| `QUANTZ_API_DATA_DIR` | No | SQLite data directory. Default `./data`; the database file is `quantz.sqlite` inside it. |
| `QUANTZ_ALLOWED_ORIGINS` | No | Comma-separated browser origins allowed by CORS, or `*` (default). Restrict this in production. |
| `QUANTZ_PUBLIC_URL` | Recommended | Public base URL used for OAuth callbacks and email links, for example `https://api.example.com`. |
| `QUANTZ_DEV_EMAIL` | No | When no Resend key is set, return verification and reset codes in API responses (`true` by default). Set `false` in production with `RESEND_API_KEY`. |
| `RESEND_API_KEY`, `QUANTZ_EMAIL_FROM` | No | Send verification and password reset email through Resend. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | No | Enable "Sign in with GitHub". Callback URL: `${QUANTZ_PUBLIC_URL}/v1/auth/github/callback`. |
| `PORT`, `HOST` | No | Listen address. Default port `8787`. |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` | No | Vercel credentials for managed Sandbox environments. |

`QUANTZ_DEV_EMAIL=false` without a Resend key means codes are not shown and not sent. Configure Resend first if you turn it off.

## Option A: Docker Compose

`infrastructure/` contains everything for a containerized deployment:

| File | Purpose |
| --- | --- |
| `infrastructure/docker-compose.yml` | API service on port 8787, an optional worker service, and an optional Caddy reverse proxy |
| `infrastructure/docker/api.Dockerfile` | Builds the API image from the repository root |
| `infrastructure/docker/worker.Dockerfile` | Multi-stage build of the Go worker |
| `infrastructure/Caddyfile` | TLS termination and reverse proxy with WebSocket support for the relay |
| `infrastructure/systemd/quantz-api.service` | systemd unit for a non-container API install |
| `infrastructure/systemd/quantz-worker.service` | systemd unit for a relay-connected worker |
| `infrastructure/.env.example` | Values you must fill before starting the stack |
| `infrastructure/README.md` | Service names, profiles and step-by-step commands |

Typical flow:

```sh
cd infrastructure
cp .env.example .env
# Edit .env: set a long API_SECRET, your domain, and optionally a worker pairing code.
docker compose up -d api
docker compose --profile proxy up -d caddy      # when you terminate TLS with Caddy
docker compose --profile worker up -d worker    # after you enroll the worker
```

Read `infrastructure/README.md` for the exact service names, volume paths and profiles in this repository, and check the API with:

```sh
curl -fsS http://localhost:8787/health
```

## Option B: Run the API directly

From the repository root:

```sh
npm ci
QUANTZ_API_SECRET="$(openssl rand -hex 32)" \
QUANTZ_API_DATA_DIR=/var/lib/quantz-api \
QUANTZ_ALLOWED_ORIGINS="https://quantz-website.vercel.app,https://quantz-ide.vercel.app" \
QUANTZ_PUBLIC_URL="https://api.example.com" \
QUANTZ_DEV_EMAIL=false \
npm run start -w @quantz/api
```

For a local trial without TLS or email:

```sh
QUANTZ_API_SECRET="$(openssl rand -hex 32)" QUANTZ_DEV_EMAIL=true npm run start -w @quantz/api
```

The server listens on `http://localhost:8787`. Confirm it is healthy:

```sh
curl -s http://localhost:8787/health
```

For systemd, install the two units from `infrastructure/systemd/`, adjust `User`, `WorkingDirectory`, `EnvironmentFile` and paths, then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now quantz-api
```

Put Caddy or another TLS reverse proxy in front of port 8787 for any non-local use. The relay path is `/relay` and needs WebSocket upgrade support; `infrastructure/Caddyfile` shows a working configuration.

## Create an account and connect a worker

1. Open the web IDE (or desktop app) and go to **Cloud & Environments → Quantz server (self-hosted API)**.
2. Enter your server URL (for example `https://api.example.com` or `http://localhost:8787`) and choose **Save**.
3. Choose **Sign in / Register…** and create the first account. With `QUANTZ_DEV_EMAIL=true`, the verification code is returned in the API response and shown in the dialog. With email configured, check your inbox.
4. After sign-in, open the **Paired worker** tab in the same panel and create a pairing code. Codes are 8 characters and expire after 10 minutes.
5. On the worker machine:

   ```sh
   quantz-worker enroll \
     --api https://api.example.com \
     --code "$PAIRING_CODE" \
     --name "build-box"
   ```

   Enrollment prints the device id and stores the device token in `~/.quantz-worker/worker.json` (mode `0600`). The API stores only a hash of the token.

6. Connect the worker outbound to the relay:

   ```sh
   quantz-worker connect \
     --relay wss://api.example.com/relay \
     --workspace /srv/workspace \
     --name "build-box"
   ```

   If `--relay` is omitted, the worker uses the saved enrollment, then `QUANTZ_RELAY_URL`, then `<api>/relay` derived from the enrolled API URL. It reconnects with backoff after network loss.

7. In the editor's **Paired worker** tab, the device shows as online. Choose **Connect**. The workspace switches to the worker's directory and the terminal, Git, search and local models become available.

Relay status is available at `GET /v1/relay/status` (authenticated). To revoke a device, delete it from the list; the API closes its socket and the editor is notified.

### Worker without relay (direct)

On a local machine or inside a trusted network you do not need the API at all:

```sh
quantz-worker serve --listen 127.0.0.1:8790 --token "$(openssl rand -hex 24)" --workspace ~/projects
```

In the editor: **Cloud & Environments → Add environment → Worker address**, URL `ws://127.0.0.1:8790`, the token, and a name. The token is checked on every connection; `/healthz` answers liveness probes without auth.

## Point the web IDE and website at your services

Build the web IDE with environment variables:

| Variable | Value |
| --- | --- |
| `VITE_QUANTZ_API_URL` | Your API base URL, for example `https://api.example.com`. The server field in Cloud & Environments can also be set at runtime. |
| `VITE_QUANTZ_PROXY_URL` | Your proxy base URL, for example `https://quantz-api.vercel.app` or your own deployment. |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Keep these if you want Quantz Cloud sign-in; leave empty for a pure self-hosted setup. |

Build the website with `VITE_IDE_URL` set to where your web IDE is served, and `VITE_WEBSITE_URL` set to the website URL.

## Deploy the stateless provider proxy

If browser users need `API Key Mode` with providers that block CORS, deploy `apps/api/vercel` as its own Vercel project:

1. Create a Vercel project (no framework, no build step needed).
2. Add `apps/api/vercel/api/proxy.js`, `apps/api/vercel/api/health.js` and a `package.json` with `{ "private": true, "type": "commonjs" }` at the project root.
3. Deploy. The functions answer at `/api/proxy` and `/api/health`.
4. Set `VITE_QUANTZ_PROXY_URL` to that deployment origin when you build the web IDE.

Verify the deployment:

```sh
curl -fsS https://YOUR-PROXY/api/health
# {"ok":true,"service":"quantz-proxy","time":...}

curl -fsS https://YOUR-PROXY/api/proxy
# usage notes
```

A request to a host outside the allowlist returns HTTP 400 with `{"error":"target_not_allowed","code":"host_not_allowed"}`. Provider requests that need a direct connection (for example local Ollama or llama.cpp) are never proxied; browsers connect to them directly.

## Backups and upgrades

- **Back up** `QUANTZ_API_DATA_DIR` (the SQLite database). Stop the API first or use a filesystem snapshot so the copy is consistent. The directory holds accounts, workspace secrets (encrypted with `QUANTZ_API_SECRET`), devices, usage and checkpoints.
- **Keep `QUANTZ_API_SECRET`** with the backup. A different secret invalidates sessions and makes stored secrets unreadable.
- **Upgrade** by pulling the new commit, running `npm ci`, rebuilding images if you use Docker, and restarting the API. Schema creation is idempotent (`create table if not exists`).
- **Worker upgrades** replace the binary and restart the service. Device enrollment survives upgrades because it is stored in `~/.quantz-worker/worker.json` (or `--data-dir`).

## Troubleshooting

| Symptom | Check |
| --- | --- |
| Editor says the server is unreachable | API is running, `QUANTZ_ALLOWED_ORIGINS` includes the editor origin, TLS certificate is valid |
| Sign-in works but relay connect fails with 401 | The editor session expired; sign in again. The worker token differs from the editor session token. |
| Worker shows offline in the editor | `quantz-worker connect` is running on the worker; the relay URL uses `wss://` when the API is HTTPS; the reverse proxy forwards WebSocket upgrades |
| Pairing code rejected | Codes expire after 10 minutes and work once. Create a new code. |
| Verification code not shown | `QUANTZ_DEV_EMAIL=true` for testing, or set `RESEND_API_KEY` and `QUANTZ_EMAIL_FROM` with `QUANTZ_DEV_EMAIL=false` |
| Browser requests fail with CORS | Add the web IDE origin to `QUANTZ_ALLOWED_ORIGINS`; for provider requests check the proxy URL and allowlist |
| Settings disappear after restart | You started the API without `QUANTZ_API_SECRET`, so the ephemeral secret changed. Restart with a fixed secret. |
