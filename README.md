# Quantz

Quantz is an AI code editor and development environment. It runs as a desktop app (Tauri 2) or in the browser, and it keeps **inference** separate from the machine that **executes** your code. Connect a worker for a real terminal, Git, tasks and files. Bring your own provider keys, use free community inference, or run GGUF models with llama.cpp on a machine you control.

**Links:** [Website](https://quantz-website.vercel.app) · [Browser IDE](https://quantz-ide.vercel.app) · [Releases](https://github.com/abgreplicationerr5-maker/Quantz/releases) · [Documentation](https://quantz-website.vercel.app/docs) · [Issues](https://github.com/abgreplicationerr5-maker/Quantz/issues)

![The Quantz editor with a connected worker: file explorer, code editor, AI chat with a live answer and the composer set to Free API](apps/website/public/screenshots/editor.png)

## Contents

- [What Quantz does](#what-quantz-does)
- [AI modes](#ai-modes)
- [Providers](#providers)
- [Workers and environments](#workers-and-environments)
- [Editor features](#editor-features)
- [Screenshots](#screenshots)
- [Install](#install)
- [Worker quick start](#worker-quick-start)
- [Cloud accounts and sync](#cloud-accounts-and-sync)
- [Self-hosting](#self-hosting)
- [Development](#development)
- [Project layout](#project-layout)
- [Status and limits](#status-and-limits)
- [License](#license)

## What Quantz does

- **Two front ends, one editor.** The browser IDE (`apps/web`) and the desktop app (`apps/desktop`) render the same editor from `packages/editor`. The desktop shell adds native menus, dialogs, a PTY bridge, the OS keychain and window controls.
- **Execution where you want it.** The editor connects to a Quantz worker through a direct authenticated WebSocket or through a relay on a Quantz API server. The worker provides the file system, terminals, Git, commands, search, Postgres queries and local models.
- **No lock-in for inference.** `API Key Mode` sends requests to providers with your keys. `Free API` uses community hosts without a key. `Local AI Model` runs weights you downloaded. `Cloud Environment` sends inference through the connected environment.
- **Your workspace stays yours.** The browser IDE is local-first: the default workspace lives in the Origin Private File System (OPFS). Conversations, settings and the encrypted vault sync to Quantz Cloud only when you sign in.
- **Open source and self-hostable.** Editor, website, API, relay, worker and Supabase migrations are in this repository under the MIT license. Run all of it on your own hardware.

## AI modes

Inference source and execution machine are independent. A cloud workspace can use a local model on a worker, and a local browser workspace can use a hosted provider.

| Category | Mode | What it does | Key needed |
| --- | --- | --- | --- |
| Cloud (default) | `API Key Mode` | Sends requests to the provider whose key you saved in the encrypted vault. Keys go only to the selected provider (through the stateless proxy or directly). | Yes |
| Cloud | `Cloud Environment` | Sends inference through the connected worker or cloud environment, using the provider credentials or models available there. | No |
| Cloud | `Free API` | Uses AI Horde (`https://oai.aihorde.net/v1`), public Hugging Face Gradio Spaces, a custom free endpoint, or Puter. Community queues and limits apply. | No |
| Local | `Local AI Model` | Runs GGUF weights you downloaded to a worker with llama.cpp (`llama-server`). The selected weights answer; there is no fallback to a hosted API. | No |

The mode names above are part of the product contract and appear exactly as written in the editor and in `packages/ai/src/modes.ts`.

## Providers

`API Key Mode` supports 19 providers, defined in `packages/providers/src/registry.ts`:

OpenAI · Anthropic · Google Gemini · OpenRouter · DeepSeek · Groq · Mistral AI · xAI · Together AI · Fireworks AI · Cerebras · Cohere · Hugging Face · Azure OpenAI · Amazon Bedrock · Cloudflare Workers AI · Ollama · llama.cpp · Custom OpenAI-compatible endpoint

Each adapter handles request shape, SSE streaming, tool calls, reasoning output where the provider exposes it, and model catalogs. Keys live in a passphrase-protected vault encrypted with AES-256-GCM (`packages/ai/src/vault.ts`). Without a vault passphrase, keys stay in memory for the session.

## Workers and environments

A worker is one static Go binary (`apps/worker`) for Linux, macOS and Windows. The editor and worker exchange JSON frames over one WebSocket; the protocol lives in `packages/shared/src/protocol.ts` and `apps/worker/internal/protocol`.

| Area | Worker operations |
| --- | --- |
| Files | `fs.list`, `fs.read`, `fs.write`, `fs.mkdir`, `fs.rename`, `fs.delete`, `fs.watch` — every path is confined to the workspace jail |
| Terminals | `pty.open`, `pty.write`, `pty.resize`, `pty.close` — real PTYs (pipe-based fallback on Windows) |
| Commands | `exec.start`, `exec.kill` with streamed `exec.output` and `exec.exit` events |
| Search | `search.grep` — regex or literal, honors `.gitignore` and `.quantzignore` |
| Git | `git.status`, `git.diff`, `git.log`, `git.branches`, `git.checkout`, `git.add`, `git.unstage`, `git.commit`, `git.push`, `git.pull`, `git.fetch`, `git.clone`, `git.init`, `git.show`, `git.blame`, `git.merge`, `git.remotes` |
| Local models | `models.list`, `models.download`, `models.pause`, `models.resume`, `models.cancel`, `models.remove`, `models.load`, `models.unload` |
| Inference | `infer.chat` and `infer.cancel` — OpenAI-compatible streaming against a loaded `llama-server` |
| Database | `db.query` — SQL against a PostgreSQL URL you supply, with row limits and timeouts |
| System | `sys.info` — OS, CPU, memory, storage, GPU and installed tools |

Two connection types exist:

- **Direct** — `quantz-worker serve --listen 127.0.0.1:8790 --token TOKEN --workspace DIR`. The editor connects to `ws://127.0.0.1:8790` (or any reachable address) with the token. Good for local machines and trusted networks.
- **Relay** — the worker dials out to a self-hosted Quantz API and the editor talks to the same relay. No inbound port is needed. Pairing uses a short-lived code from the editor (`quantz-worker enroll`), and the worker stores the issued device token locally.

Local model downloads never start without an explicit request. Before any download, the editor shows a confirmation dialog with the repository, file, quantization, byte size, target machine and a memory estimate. The worker verifies the file with SHA-256 after download.

## Editor features

- **Code editing** — local Monaco 0.58 with TypeScript, JavaScript, JSON, CSS/HTML workers, TOML grammar, dynamic theme from CSS variables, tabs, split panes, breadcrumbs, minimap, go-to-line, find/replace and format.
- **Inline AI edit (`Ctrl+K`)** — describe a change for the selection or the cursor. The reply becomes a diff in a review dock. Accept or reject each hunk; the accepted hunks apply to the file and a checkpoint is saved first.
- **AI chat** — agent modes `Ask` (read-only), `Edit` (file edits with `apply_patch` / `create_file`), `Agent` (all tools), `Plan` (read-only implementation plan), `Debug` (edits plus commands and tests) and `Review` (read-only review of the changeset); streamed replies with reasoning and token usage; attachments (files and images); context chips for `@file`, `@problems`, `@git` and codebase references; history with pin and delete; edit and resend; regenerate; branch a conversation.
- **Agent tools** — `read_file`, `list_dir`, `search_code`, `create_file`, `apply_patch`, `delete_file`, `run_command`, `run_tests`, `run_build`, `git_status`, `git_diff`, `get_diagnostics`, `fetch_docs`, `install_dependency`, `open_preview`, `take_screenshot`. Destructive actions ask for approval.
- **MCP servers** — connect Model Context Protocol servers from **Settings → MCP servers**. Quantz speaks Streamable HTTP (JSON or SSE responses) and falls back to legacy HTTP + SSE. Servers and tools have on/off switches; tools marked read-only join every agent mode, other MCP tools ask for approval unless you allow them or use Full auto. Server URLs and headers stay in local storage.
- **Checkpoints** — AI edits save a snapshot before writing. Restore a checkpoint from Explorer or `Ctrl+Shift+[`.
- **Ghost-text completions** — inline suggestions in the editor (Tab accepts, Esc dismisses) in cloud API and free modes.
- **Model picker** — search, recents, favorites, provider logos, context-window and pricing badges, live provider catalogs, AI Horde models with worker counts and queue length.
- **Models & Keys** — vault setup and unlock, API key forms for all 19 providers with a "Save & test" check, model catalog browser, Free API provider settings (AI Horde, Gradio Spaces, custom endpoint, Puter), local model list, Hugging Face GGUF search, download progress with pause/resume/cancel, load and unload.
- **Explorer, search, source control** — file tree with open editors and checkpoints; project-wide search; Git status, diffs, staging, branches, commit, recent commits, clone; GitHub connection with a personal access token (repo list, clone).
- **Bottom panel** — xterm terminals backed by worker PTYs or the desktop PTY bridge; problems from editor markers; output channels; ports with preview open/remove/add; tasks and runs.
- **Previews** — preview overlay with device sizes; port detection from terminal output; run panel detects the project type and can open preview URLs.
- **Run & Debug panel** — detects the project, runs tasks and shell commands on the connected environment, and keeps recent runs.
- **Database panel** — run SQL against a PostgreSQL connection through the worker, browse results and export CSV.
- **Deployments panel** — connect a Vercel token, list your projects and recent deployments, open a deployment in Vercel, and copy the `npx vercel deploy --prod` command to run in a connected terminal.
- **Extensions panel** — custom themes (create, import, activate) and an Open VSX registry browser to search and install VS Code-compatible extension packages into the workspace (`packages/extensions`).
- **Cloud & Environments panel** — add direct workers, pair relay workers, see system info and activity, configure a self-hosted Quantz server.
- **Command palette** — `Ctrl+Shift+P` lists every command with its shortcut; quick open files with `Ctrl+P` and symbols with `Ctrl+Shift+O`.

## Screenshots

All screenshots show the real editor running against a connected worker, a live AI Horde model and the real Hugging Face API.

| | |
| --- | --- |
| ![Inline edit review dock with a proposed JSDoc patch](apps/website/public/screenshots/inline-edit.png) **Inline AI edit** — proposed patch with per-hunk controls and a saved checkpoint | ![Connect environment dialog](apps/website/public/screenshots/cloud.png) **Connect environment** — direct worker form and relay pairing |
| ![Model picker with AI Horde models](apps/website/public/screenshots/model-picker.png) **Model picker** — live catalog, context window, capabilities and queue data | ![Download confirmation dialog for a GGUF model](apps/website/public/screenshots/local-model.png) **Local AI Model** — file size, quantization and memory estimate before any download |
| ![Terminal running commands on a worker](apps/website/public/screenshots/terminal.png) **Terminal** — real PTY on the connected worker | ![Source control panel after a commit](apps/website/public/screenshots/git.png) **Source control** — status, staging, commits and branches |

## Install

### Browser IDE

Open [quantz-ide.vercel.app](https://quantz-ide.vercel.app). No install is needed. The default workspace is stored in your browser. To use real terminals, Git and local models, connect a worker (see below).

### Desktop app

Download the installer for your platform from [GitHub Releases](https://github.com/abgreplicationerr5-maker/Quantz/releases):

| Platform | Files |
| --- | --- |
| Windows 10/11 x64 | `.exe` (NSIS installer) and `.msi` |
| Linux x86-64 | `.AppImage` and `.deb` (needs WebKitGTK 4.1) |
| macOS 11+ | `.dmg` for Apple Silicon (`aarch64`) and Intel (`x64`). |

Desktop builds are unsigned. SHA-256 checksums for every installer and worker binary are in `SHA256SUMS.txt` on each release. Tauri builds are produced by `.github/workflows/release.yml`.

### Worker

Linux and macOS:

```sh
curl -fsSL https://raw.githubusercontent.com/abgreplicationerr5-maker/Quantz/main/scripts/install-worker.sh | bash
quantz-worker --version
```

Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/abgreplicationerr5-maker/Quantz/main/scripts/install-worker.ps1 | iex
quantz-worker --version
```

The scripts download the release asset for your OS and architecture (`quantz-worker-<os>-<arch>`, with `.exe` on Windows) from GitHub Releases. You can also download the binary yourself from the Releases page, or build it from source:

```sh
cd apps/worker && go build -o bin/quantz-worker ./cmd/quantz-worker
```

## Worker quick start

### Direct connection (local machine or LAN)

```sh
# On the machine that runs the code
quantz-worker serve \
  --listen 127.0.0.1:8790 \
  --token "$(openssl rand -hex 24)" \
  --workspace ~/projects

# In the editor: Cloud & Environments → Add environment → Worker address
# URL: ws://127.0.0.1:8790    Token: the value you generated    Name: Build box
```

Add `--data-dir DIR` to store worker state somewhere else. Add `--llama-server /path/to/llama-server` to enable `Local AI Model` mode with your llama.cpp build (or set `QUANTZ_LLAMA_SERVER`).

### Relay connection (through a Quantz API server)

```sh
# 1. In the editor: Cloud & Environments → Paired worker → create a pairing code.
# 2. On the worker machine, redeem the code once:
quantz-worker enroll --api https://your-quantz-api --code "$PAIRING_CODE" --name "build-box"

# 3. Connect outbound to the relay:
quantz-worker connect --workspace ~/projects --name "build-box"
```

The worker saves its device token in `~/.quantz-worker/worker.json` (mode `0600`) and reconnects with backoff. If `--relay` is omitted, `quantz-worker connect` uses the saved enrollment, then `QUANTZ_RELAY_URL`, then `<enrolled api>/relay`. Revoke a device from the environment list to cut its access immediately. `quantz-worker doctor` prints hardware, tools, workspace jail and llama.cpp availability.

## Cloud accounts and sync

Quantz Cloud uses Supabase for accounts and storage. The schema is in [`supabase/migrations/20261231000001_init.sql`](supabase/migrations/20261231000001_init.sql):

| Table | Contents |
| --- | --- |
| `profiles` | One row per account, filled by a trigger on `auth.users` |
| `conversations` | Chat transcripts with title, pinned flag and `updated_at` (epoch ms) |
| `user_settings` | Editor settings JSON |
| `vault_items` | One ciphertext blob for the encrypted credential vault |

Every table has row-level security so a user reads and writes only rows where `auth.uid() = user_id`. The vault blob is encrypted in the browser or desktop app with AES-256-GCM under a key derived from the vault passphrase; the server never sees the key or plaintext keys.

Signed-in users sync conversations, settings and the encrypted vault blob. The local copy stays authoritative: sync failures never interrupt editing. Workspace files, source code and terminal state never go to Quantz Cloud.

Free API, Local AI Model and worker use need no Quantz account.

## Self-hosting

The full stack can run on your own servers. See [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

- `apps/api` is a Node HTTP server with SQLite storage (`node:sqlite`), accounts, workspaces, secrets, usage, checkpoints, worker pairing, the WebSocket relay and a REST API. Start it with `QUANTZ_API_SECRET=... npm run dev -w @quantz/api` or with `infrastructure/docker-compose.yml`.
- `apps/worker` runs beside the API or behind your own network and connects to the relay with `quantz-worker connect`.
- `apps/api/vercel/api/proxy.js` is a standalone serverless function that forwards inference requests to allowlisted provider hosts and streams responses. It does not store or log payloads, and it never proxies local worker endpoints. Deploy it on Vercel as the `api/` directory.
- Point the web IDE at your API with `VITE_QUANTZ_API_URL`. Point the website at your IDE with `VITE_IDE_URL`.

The hosted proxy for this repository runs at `https://quantz-api.vercel.app` (`GET /api/health` returns its status).

## Development

Requirements: Node.js 20 or newer (the API needs 22.5 or newer for `node:sqlite`), npm, Go 1.22+ for the worker, and Rust with Tauri prerequisites for the desktop app.

```sh
npm install
npm run dev            # browser IDE on http://localhost:5173
npm run dev:website    # website on http://localhost:5174
npm run dev:desktop    # Tauri desktop app (Vite on :1420)
npm run build          # website, web IDE and desktop frontend
npm run typecheck      # all workspaces
npm test               # Vitest suites
npm run test:worker    # Go tests in apps/worker
```

Dev environment variables (see `.env.example`):

| Variable | Used by | Purpose |
| --- | --- | --- |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Web IDE, website | Quantz Cloud accounts, sync and the website `/account` page |
| `VITE_QUANTZ_PROXY_URL` | Web IDE | Full URL of the stateless proxy endpoint, for example `https://quantz-api.vercel.app/api/proxy` |
| `VITE_QUANTZ_API_URL` | Web IDE | Base URL of a self-hosted Quantz API (optional) |
| `VITE_IDE_URL`, `VITE_WEBSITE_URL`, `VITE_GITHUB_REPO` | Website | Links and release source |
| `QUANTZ_API_SECRET`, `QUANTZ_API_DATA_DIR`, `QUANTZ_ALLOWED_ORIGINS`, `QUANTZ_PUBLIC_URL`, `QUANTZ_DEV_EMAIL` | API | Server signing secret, SQLite directory, CORS origins, public URL, dev email mode |
| `RESEND_API_KEY`, `QUANTZ_EMAIL_FROM`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | API | Transactional email and GitHub OAuth (optional) |
| `QUANTZ_RELAY_URL`, `QUANTZ_WORKER_WORKSPACE`, `QUANTZ_WORKER_DATA_DIR`, `QUANTZ_LLAMA_SERVER`, `HF_TOKEN` | Worker | Relay endpoint, default workspace, worker state, llama-server path, Hugging Face token |
| `VERCEL_TOKEN`, `VERCEL_TEAM_ID`, `VERCEL_PROJECT_ID` | API / environments | Optional Vercel Sandbox environments |

More detail: [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) and [CONTRIBUTING.md](CONTRIBUTING.md).

## Project layout

| Path | Role |
| --- | --- |
| `apps/web` | Browser IDE shell (Vite + React, static build) |
| `apps/desktop` | Tauri 2 desktop shell in Rust around the same editor |
| `apps/website` | Public website: home, download, docs, releases, changelog, status, account, legal |
| `apps/api` | Self-hosted Node API, SQLite storage and WebSocket relay; `apps/api/vercel` holds the serverless proxy |
| `apps/worker` | Go worker binary for Linux, macOS and Windows |
| `packages/editor` | Editor application: layout, panels, chat, agent UI, checkpoints, themes, Monaco, xterm |
| `packages/providers` | Adapters for the 19 providers, SSE parsing, tool calls, reasoning, catalogs, capabilities |
| `packages/ai` | Mode definitions, vault encryption, Free API clients, usage accounting |
| `packages/agent` | Agent loop, tools, patch engine, codebase index, secret guard, checkpoints hook, Model Context Protocol client (`mcp.ts`) |
| `packages/inference` | Hugging Face model search, GGUF metadata, quantization and hardware-fit planner |
| `packages/environments` | Worker client, transports, relay/API client, Vercel Sandbox client |
| `packages/git` | Git diffs, GitHub API client, issue-to-task helpers |
| `packages/database` | SQL statement splitting, PostgreSQL URL handling, connection service, CSV formatting |
| `packages/extensions` | Open VSX client, VSIX handling, theme parsing, extension host SDK |
| `packages/shared` | Shared types, worker protocol definitions, utilities |
| `packages/ui` | Design tokens, Tailwind preset, primitives, provider logos |
| `supabase/migrations` | Quantz Cloud database schema and row-level security |
| `infrastructure` | Docker, Compose, Caddy and systemd files for self-hosting |
| `scripts` | Worker install scripts for Linux, macOS and Windows, and the GitHub OAuth setup helper for Supabase |
| `docs` | Architecture, self-hosting, cloud and development guides |

## Status and limits

- Version `0.1.0`. The desktop binaries are unsigned; configure signing and notarization in your own CI secrets to remove warnings.
- Desktop installers for all platforms are built by the release workflow. The Rust shell could not be compiled in the environment where this release was prepared, so the first real build of the Tauri crate happens in GitHub Actions.
- Quantz Cloud needs your own Supabase project with `supabase/migrations/20261231000001_init.sql` applied and `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` set. GitHub sign-in needs a GitHub OAuth App and the provider enabled in that Supabase project: run `scripts/configure-github-oauth.sh` or use the Supabase dashboard (see [docs/CLOUD.md](docs/CLOUD.md)). Email and password sign-in works without it; the GitHub button stays disabled with a hint until the provider is enabled.
- Managed Vercel Sandbox environments need a Vercel token. Without one, use a worker.
- Local AI Model needs a `llama-server` binary from llama.cpp on the worker machine or the desktop app.
- Free API requests are handled by community volunteers and third-party hosts. Queues are common and limits apply.
- A Debug Adapter Protocol debugger is not implemented. The Run & Debug panel runs tasks and shell commands; it is not a DAP debugger.
- MCP support covers remote servers over Streamable HTTP and legacy HTTP + SSE. Local stdio servers are not supported, and each server must allow browser requests from the IDE origin (CORS).

## License

MIT. See [LICENSE](LICENSE).
