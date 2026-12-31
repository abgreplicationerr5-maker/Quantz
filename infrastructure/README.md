# Quantz infrastructure

Self-hosting files for the Quantz backend: the API + WebSocket relay (`apps/api`), a containerised
worker (`apps/worker`), TLS termination with Caddy, systemd units, and the worker install scripts.

```
infrastructure/
  docker/api.Dockerfile      API + relay image (Node 24, tsx, ws; non-root; /data volume)
  docker/worker.Dockerfile   worker image (static Go binary + git/bash/node on Alpine)
  docker-compose.yml         api, worker (profile worker), caddy (profile tls)
  Caddyfile                  TLS reverse proxy for {$QUANTZ_DOMAIN} → api:8787 (HTTP + WebSocket)
  systemd/quantz-api.service systemd unit for the API
  systemd/quantz-worker.service systemd unit for a relay-connected worker
  .env.example               every variable the compose stack reads
scripts/
  install-worker.sh          Linux/macOS installer (GitHub Releases, SHA-256 verified)
  install-worker.ps1         Windows installer (GitHub Releases, SHA-256 verified)
```

The managed Quantz cloud (accounts, synced conversations, encrypted vault) uses Supabase; the schema
lives in `supabase/migrations/`. The stateless provider proxy for browser builds lives in
`apps/api/vercel/` and is deployed separately (see below). You do **not** need this stack to use the
web IDE or desktop app with BYOK keys, Free API or a direct local worker; it is required for
self-hosted accounts, worker pairing and the relay.

## 1. Run the API with Docker Compose

Requirements: Docker Engine 24+ with Compose v2.

```bash
cd infrastructure
cp .env.example .env
# Set at least QUANTZ_API_SECRET; generate one with: openssl rand -hex 32
$EDITOR .env

docker compose up -d --build
docker compose logs -f api
curl -s http://localhost:8787/health
# {"ok":true,"service":"quantz-api","version":"0.1.0","time":...}
```

By default the API is published on `127.0.0.1:8787` only. API data (SQLite database, encrypted
secrets, device tokens, pairing codes) is stored in the `quantz-data` volume at `/data`.

Key environment variables (full list with comments in `.env.example`):

| Variable | Purpose |
| --- | --- |
| `QUANTZ_API_SECRET` | Signs sessions and worker device tokens. Required; without it every restart invalidates logins and devices. |
| `QUANTZ_ALLOWED_ORIGINS` | Comma-separated browser origins allowed by CORS, or `*`. |
| `QUANTZ_PUBLIC_URL` | Public base URL used in OAuth callbacks and email links. |
| `QUANTZ_DEV_EMAIL` | `false` in production. When no Resend key is set and this is `true`, verification/reset tokens are returned in API responses. |
| `RESEND_API_KEY`, `QUANTZ_EMAIL_FROM` | Transactional email through Resend. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Enables "Sign in with GitHub" on your server. Callback: `<QUANTZ_PUBLIC_URL>/v1/auth/github/callback`. |
| `API_BIND_ADDRESS`, `API_PORT` | Host interface/port published by Compose (the container always listens on 8787). |

### TLS with Caddy (profile `tls`)

Point a DNS `A`/`AAAA` record (for example `api.example.com`) at the host, open ports 80 and 443,
then in `.env`:

```dotenv
QUANTZ_DOMAIN=api.example.com
QUANTZ_PUBLIC_URL=https://api.example.com
API_BIND_ADDRESS=127.0.0.1
```

```bash
docker compose --profile tls up -d --build
curl -s https://api.example.com/health
```

Caddy obtains and renews certificates automatically and proxies both HTTP and the `/relay` WebSocket
upgrade to `api:8787`. Configure the editor's self-hosted server URL as `https://api.example.com`
(Cloud → Quantz server → Server URL → Sign in / Register). The relay URL derived from that server URL
is `wss://api.example.com/relay`.

## 2. Pair a worker

A worker redeems a single-use pairing code (valid for 10 minutes) once; the device token is stored in
the worker data directory (`/data/worker.json`, mode 0600 inside the container, or
`~/.quantz-worker/worker.json` on a host install).

### From the editor (recommended)

1. Sign in to your server: Cloud panel → **Quantz server** → enter `https://api.example.com` → **Sign in / Register**.
2. Cloud panel → **Paired workers** → **Create pairing code**.
3. Run the enroll command the panel shows on the worker machine:
   ```bash
   quantz-worker enroll --api https://api.example.com --code ABCD-1234 --name "Office workstation"
   ```
4. Start the worker: `quantz-worker connect --workspace /path/to/code`. It appears online in the panel; click **Connect**.

### With curl (no editor needed)

```bash
API=https://api.example.com   # or http://localhost:8787 for the local Compose API

# 1. Create an account (returns a session token immediately; email verification is separate).
curl -sX POST "$API/v1/auth/register" -H 'Content-Type: application/json' \
  -d '{"email":"you@example.com","password":"at-least-8-chars","name":"You"}'
# → {"user":{...},"token":"<session token>","expiresAt":...,"verification":{...}}
TOKEN="<paste token>"

# 2. Create a workspace; note its id ("ws_...").
curl -sX POST "$API/v1/workspaces" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Build box","kind":"worker"}'
# → {"workspace":{"id":"ws_...",...}}

# 3. Create a one-time pairing code.
curl -sX POST "$API/v1/workers/pairing" -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"workspaceId":"ws_...","name":"Docker worker"}'
# → {"code":"ABCD-1234","expiresAt":...,"workspaceId":"ws_...","expiresInSeconds":600}
```

Sign in from an editor with `POST $API/v1/auth/login` (same body shape as register) to obtain a
session token for the relay client. Workers enroll server-side with no account:
`POST $API/v1/workers/enroll {"code":"ABCD-1234","name":"...","info":{}}` returns
`{deviceId, token, workspaceId}`; the `quantz-worker enroll` command wraps this for you.

### Worker in Docker Compose (profile `worker`)

```bash
cd infrastructure
# Put the one-time code in .env:
#   WORKER_PAIRING_CODE=ABCD-1234
#   WORKER_NAME=Docker build box
docker compose --profile worker up -d --build
docker compose logs -f worker
```

On first start the container runs `quantz-worker enroll` against `http://api:8787`, saving the device
token in the `quantz-worker-data` volume. Later starts reuse the saved enrollment and run
`quantz-worker connect --relay ws://api:8787/relay --workspace /workspace`. The workspace is bind-mounted
from `${WORKER_WORKSPACE_DIR:-./workspace}` on the host. If the pairing code expires before the worker
starts, create a new code and restart the worker; codes are single use.

> The code cannot be reused after enrollment. To re-pair, remove the `quantz-worker-data` volume
> (`docker compose --profile worker down` then `docker volume rm quantz_quantz-worker-data`) and use a
> new code.

### Worker on a host machine

```bash
# Linux / macOS
curl -fsSL https://raw.githubusercontent.com/abgreplicationerr5-maker/Quantz/main/scripts/install-worker.sh | bash
# or from a checkout
./scripts/install-worker.sh --version v0.1.0

# Windows (PowerShell)
powershell -ExecutionPolicy Bypass -File scripts\install-worker.ps1 -AddToPath
```

The installers download `quantz-worker-<os>-<arch>[.exe]` from GitHub Releases, verify it against
`quantz-worker_SHA256SUMS.txt` when published, and print the version. Then:

```bash
quantz-worker serve --listen 127.0.0.1:8790 --workspace ~/code   # direct worker for the local IDE
# or
quantz-worker enroll --api https://api.example.com --code ABCD-1234 --name "Office workstation"
QUANTZ_RELAY_URL=wss://api.example.com/relay quantz-worker connect --workspace /srv/quantz/workspace
```

`quantz-worker doctor` checks the workspace jail, installed tools and llama.cpp availability.
Optional environment: `QUANTZ_LLAMA_SERVER` (path to `llama-server`, enables Local AI Model mode),
`HF_TOKEN` (gated Hugging Face repositories).

## 3. Run with systemd

See the header comments in `systemd/quantz-api.service` and `systemd/quantz-worker.service` for the
full install commands. Summary:

```bash
sudo useradd --system --home /opt/quantz --shell /usr/sbin/nologin quantz
sudo git clone https://github.com/abgreplicationerr5-maker/Quantz /opt/quantz
cd /opt/quantz && sudo npm ci && sudo chown -R quantz:quantz /opt/quantz
sudo mkdir -p /etc/quantz
sudo install -m 600 -o root -g root /dev/null /etc/quantz/api.env   # fill in values from .env.example
sudo cp infrastructure/systemd/quantz-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now quantz-api
```

The API unit runs as an unprivileged `quantz` user, keeps its database in
`/var/lib/quantz-api` (`StateDirectory=quantz-api`) and is hardened with `ProtectSystem=strict`,
`NoNewPrivileges`, an empty capability set and a restricted address-family set. Put Caddy or nginx in
front for TLS.

The worker unit runs `quantz-worker connect` as a `quantz-worker` system user. Enroll once as that user
before enabling the service (see the unit header). It keeps write access to its state directory and
workspace, and needs `QUANTZ_WORKER_DATA_DIR`, `QUANTZ_WORKER_WORKSPACE` and `QUANTZ_RELAY_URL` in
`/etc/quantz/worker.env`.

## 4. Vercel stateless provider proxy

`apps/api/vercel/` is a standalone Vercel project (no build step): `api/proxy.js` and `api/health.js`
are CommonJS Node functions. `POST /api/proxy` accepts
`{ "url": "https://api.openai.com/v1/chat/completions", "method": "POST", "headers": { ... }, "body": ... }`,
forwards only to an allowlist of provider hosts over HTTPS and streams the response (including SSE).
It does not store or log credentials, and it intentionally refuses local addresses such as
`localhost:11434`.

Deploy it as its own Vercel project with **Root Directory** `apps/api/vercel` (Framework preset:
Other, no build command, no output directory), or deploy the two files as inline functions. The
production instance used by the Quantz web IDE is `https://quantz-api.vercel.app`:

```bash
curl -s https://quantz-api.vercel.app/api/health
curl -s -X POST https://quantz-api.vercel.app/api/proxy -H 'Content-Type: application/json' \
  -d '{"url":"https://huggingface.co/api/models?search=TinyLlama%20GGUF&limit=1","method":"GET"}'
```

Self-hosted deployments can point the editor at their own proxy copy with `VITE_QUANTZ_PROXY_URL`
at build time.

## 5. Backups and upgrades

- **API data**: SQLite database at `/data/quantz.sqlite` plus WAL files inside the `quantz-data`
  volume. Take a consistent snapshot with `VACUUM INTO` (no downtime needed):
  ```bash
  docker compose exec api node --input-type=module -e \
    "import { DatabaseSync } from 'node:sqlite'; const db = new DatabaseSync('/data/quantz.sqlite'); const out = '/data/backup-' + new Date().toISOString().slice(0, 10) + '.sqlite'; db.exec(\"VACUUM INTO '\" + out + \"'\"); console.log('wrote', out);"
  docker compose cp api:/data/backup-$(date +%F).sqlite ./quantz-backup.sqlite
  ```
  The backup contains encrypted secret values (AES-256-GCM) and hashed device tokens; treat it as
  sensitive. `QUANTZ_API_SECRET` is not stored in the database - keep it in your secret manager.
- **Worker data**: `/data/worker.json` (device token and relay URL). Re-enrolling with a new pairing
  code replaces it.
- **Upgrades**: `git pull`, then `docker compose build --pull && docker compose up -d` (or
  `docker compose --profile worker up -d --build`). For systemd: `git pull && npm ci` in `/opt/quantz`
  then `sudo systemctl restart quantz-api`; replace `/usr/local/bin/quantz-worker` with the new release
  binary and `sudo systemctl restart quantz-worker`.
- **Firewall**: expose only 80/443 (Caddy). Keep 8787 bound to `127.0.0.1` when using the TLS profile.
  Workers connect outbound to `/relay`; no inbound port is needed on worker machines.
