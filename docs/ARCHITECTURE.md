# Architecture

Quantz is one npm workspace monorepo with five applications and a set of shared packages. The same editor frontend runs in the browser and in the desktop shell. Compute is delegated to a worker. Inference is chosen independently of the workspace.

## Runtime shape

```
Browser IDE (static) ─┐
                      ├─ shared editor frontend ── provider adapters ── model providers
Desktop (Tauri 2) ────┘            │
                                   ├── /api/proxy (stateless, allowlisted hosts) ── providers that block browser CORS
                                   ├── REST ── Quantz API (SQLite) or Supabase (Postgres + RLS)
                                   └── WebSocket ── relay or direct ── quantz-worker
                                                                          ├─ files, PTYs, exec, search, git
                                                                          ├─ PostgreSQL queries
                                                                          └─ GGUF downloads + llama-server
```

The hosted website and browser IDE are static builds. They hold no server state. The only hosted server-side code for a standard deployment is the stateless provider proxy and Supabase.

## Applications

| Path | Role |
| --- | --- |
| `apps/web` | Browser IDE shell. Renders `QuantzEditorRoot` from `@quantz/editor`, sets the page title, favicon and base styles. |
| `apps/desktop` | Tauri 2 shell in Rust around the same editor. Native menus, window controls, file system commands, PTY bridge, keychain access and window state live in `src-tauri/src`. |
| `apps/website` | Public website. Routes: `/`, `/download`, `/docs` (`installation`, `providers`, `cloud`, `shortcuts`, `models`, `architecture`), `/releases`, `/changelog`, `/status`, `/account`, `/privacy`, `/terms`. |
| `apps/api` | Self-hosted Node HTTP API and WebSocket relay. Uses `node:sqlite` for storage. `apps/api/vercel` contains the standalone serverless proxy functions deployed to Vercel. |
| `apps/worker` | Single Go binary for Linux, macOS and Windows. Owns workspace execution and local inference. |

## Packages

| Package | Responsibility |
| --- | --- |
| `packages/shared` | Shared TypeScript types, the worker protocol type map (`protocol.ts`), provider API types, utilities. |
| `packages/providers` | Registry of 19 providers, adapters, OpenAI-compatible base, SSE parsing, reasoning tag extraction, AWS SigV4 signing, capability inference, tests. |
| `packages/ai` | Mode definitions (`modes.ts`), AES-256-GCM vault (`vault.ts`), usage accounting, Free API clients (`free/aihorde.ts`, `free/gradio.ts`, `free/custom.ts`, `free/puter.ts`, streaming parser). |
| `packages/agent` | Agent loop (`loop.ts`), tool definitions (`tools.ts`), patch engine (`patch.ts`: parse, apply, per-hunk selection), codebase symbol index (`codebase.ts`), references (`references.ts`), secret guard (`secret-guard.ts`), Model Context Protocol client (`mcp.ts`: Streamable HTTP with JSON or SSE responses, legacy HTTP + SSE fallback, tool annotations, result formatting). |
| `packages/inference` | Hugging Face model search, GGUF metadata parsing, quantization labels, recommended models, hardware-fit planner. |
| `packages/environments` | WebSocket and direct transports, `WorkerClient`, relay/API client, Vercel Sandbox client. |
| `packages/git` | Diff helpers, GitHub API client, issue-to-task helpers, pull request body builders. |
| `packages/database` | SQL statement splitting, PostgreSQL URL parsing and labels, query service, CSV formatting. |
| `packages/extensions` | Open VSX registry client, VSIX handling, theme parsing (JSONC), extension host SDK. |
| `packages/editor` | The editor application: state stores (`app-store`, `chat-store`, `env-store`, `mcp-store`), runtime and services (`lib/runtime.tsx`, `lib/chat.ts`, `lib/credentials.ts`, `lib/environments.ts`, `lib/agent-runtime.ts`, `lib/mcp-runtime.ts`, `lib/fs.ts`, `lib/auth.ts`), UI components (panels, chat, dialogs, editor). |
| `packages/ui` | Design tokens, Tailwind preset, primitives, icons and provider logos. |

`packages/terminal` exists as a reserved workspace with no source files; terminal rendering lives in the editor's bottom panel using xterm, and PTY handling lives in the worker and the Tauri shell.

## AI request flow

The user picks a category (`Cloud` or `Local`) and a mode inside it. `packages/editor/src/lib/chat.ts` resolves the mode in `buildCaller()` and returns a streaming caller plus display metadata.

### API Key Mode

1. The key is read from the unlocked vault (or from session memory).
2. The provider adapter builds the request. The desktop app calls provider hosts directly when it can.
3. In the browser, providers that do not allow the page origin go through a proxy. The hosted proxy is `apps/api/vercel/api/proxy.js` at `VITE_QUANTZ_PROXY_URL`, or a direct worker. The proxy forwards only to an allowlist of provider hosts over HTTPS and streams the response, including SSE.
4. Streaming events become text, reasoning, tool calls and usage in the chat panel.

Providers: OpenAI, Anthropic, Google Gemini, OpenRouter, DeepSeek, Groq, Mistral AI, xAI, Together AI, Fireworks AI, Cerebras, Cohere, Hugging Face, Azure OpenAI, Amazon Bedrock, Cloudflare Workers AI, Ollama, llama.cpp and Custom OpenAI-compatible.

### Cloud Environment

Inference requests go through the connected environment (`infer.chat` on the worker) using the credentials or models available there. The worker forwards to an already loaded `llama-server` for local models, or to the configured provider endpoint. The selected model answers; there is no silent fallback.

### Free API

- **AI Horde** — model catalog from the public API, anonymous key by default, OpenAI-compatible chat completions at `https://oai.aihorde.net/v1`. Jobs queue and run on volunteers' workers.
- **Gradio Spaces** — public Hugging Face Spaces called through `@gradio/client`.
- **Custom Free Endpoint** — an OpenAI-compatible URL with no key.
- **Puter** — the Puter.js chat interface when the host page provides it.

### Local AI Model

1. The Models panel searches Hugging Face for GGUF repositories and lists files with quantization, size and SHA-256 where available.
2. A download starts only after the confirmation dialog. The dialog shows repository, file, size in bytes, target machine, and a RAM estimate for the chosen context.
3. The worker downloads with Range resume, verifies SHA-256, writes sidecar metadata and reports progress events. Downloads can pause, resume or cancel.
4. Loading starts `llama-server` on loopback with CPU threads, context size and GPU layers; health is checked before the model is marked loaded.
5. Chat and inline edit calls stream from the loaded model through `infer.chat`.

## Agent loop

`packages/agent/src/loop.ts` runs a tool-calling loop over a provider stream. `packages/editor/src/lib/agent-runtime.ts` implements the runtime the loop calls into.

- **Modes** (defined in `packages/agent/src/loop.ts`): `Ask` (read-only tools), `Edit` (read-only plus `apply_patch` and `create_file`, no commands), `Agent` (all tools), `Plan` (read-only implementation plan), `Debug` (edit tools plus execution tools) and `Review` (read-only review of the changeset). `Edit`, `Agent` and `Debug` are destructive modes and can ask for approval.
- **Tools:** `read_file`, `list_dir`, `search_code`, `create_file`, `apply_patch`, `delete_file`, `run_command`, `run_tests`, `run_build`, `git_status`, `git_diff`, `get_diagnostics`, `fetch_docs`, `install_dependency`, `open_preview`, `take_screenshot`.
- **Approvals:** tools marked destructive ask for confirmation in the chat panel before they run (permission depends on the tool, the mode and the autonomy setting; `delete_file` always asks). The pending approval is a promise resolved by Approve or Deny.
- **Checkpoints:** before the first edit of a turn, the loop calls the checkpoint hook with the affected paths. The editor stores snapshots and lists them under Checkpoints in Explorer.
- **Secret guard:** file reads and search results pass through `secret-guard.ts` so `.env` files and key-like files are not sent to a model.
- **Codebase index:** incremental symbol and full-text index over the workspace, honoring `.gitignore` and `.quantzignore`.
- **Context references:** the composer resolves `@file`, `@problems`, `@git` and `@codebase` style references into prompt context.

Inline AI edit (`Ctrl+K`) uses a separate prompt path: `requestInlineEdit` returns text plus `insert` or `replace` kind. The editor builds proposed content with `applyInlineText` (keeps cursor inserts on their own lines), computes review hunks with `computeFileHunks`, and applies selected hunks with `applyHunkSelection` after taking a checkpoint.

## Worker and protocol

The protocol is JSON frames over one WebSocket. `packages/shared/src/protocol.ts` defines the request and event map; `apps/worker/internal/protocol` mirrors it in Go.

| Group | Operations |
| --- | --- |
| Files | `fs.list`, `fs.read`, `fs.write`, `fs.mkdir`, `fs.rename`, `fs.delete`, `fs.watch`, event `fs.changed` |
| Exec | `exec.start`, `exec.kill`, events `exec.output`, `exec.exit` |
| Terminals | `pty.open`, `pty.write`, `pty.resize`, `pty.close`, events `pty.data`, `pty.exit` |
| Search | `search.grep` |
| Git | `git.status`, `git.diff`, `git.log`, `git.branches`, `git.checkout`, `git.add`, `git.unstage`, `git.commit`, `git.push`, `git.pull`, `git.fetch`, `git.clone`, `git.init`, `git.show`, `git.blame`, `git.merge`, `git.remotes` |
| Models | `models.list`, `models.download`, `models.pause`, `models.resume`, `models.cancel`, `models.remove`, `models.load`, `models.unload` |
| Inference | `infer.chat`, `infer.cancel`, events `infer.delta`, `infer.reasoning`, `infer.tool_call`, `infer.usage`, `infer.done`, `infer.error` |
| Database | `db.query` |
| System | `sys.info` |

**Direct connection.** `quantz-worker serve` opens a WebSocket listener. Clients must present the token as a query parameter or bearer header. The listener answers `/healthz` for probes.

**Relay connection.** The worker dials out to a Quantz API with its device id and token. Editors connect to the same relay path with their session token. The relay matches frames by device id and forwards them unchanged. Requests to an offline device receive `worker_offline`.

**Confinement.** Every path is resolved inside the workspace root. Symlink escapes and `..` traversal are rejected. One-shot commands have a timeout and exit code 124 on expiry.

## Editor runtime

- `bootQuantz()` initializes storage, settings, authentication, credentials, catalog refresh, environments and listeners once.
- `useAppStore` holds layout, tabs, tabs content state, palette, dialogs, settings, auth and active workspace info, and persists a layout/settings snapshot.
- `useChatStore` holds conversations, drafts, attachments, context chips, streaming state, approvals, model downloads and runtime events.
- `useEnvStore` holds environments, worker models, terminal tabs and activity log.
- File access goes through a file system provider: worker file system when an environment is active, Tauri commands on desktop, or OPFS/local folder in the browser.
- Terminal I/O goes through the worker PTY when an environment is active, or through the Tauri PTY bridge on desktop. The browser without a worker has no local shell.
- The layout becomes overlay drawers below 960 px viewport width so the editor keeps usable width.

## MCP servers

The editor connects to remote Model Context Protocol servers directly from the browser or webview.

- `packages/agent/src/mcp.ts` implements the client: JSON-RPC 2.0 over Streamable HTTP (`initialize`, `notifications/initialized`, paginated `tools/list`, `tools/call`) and a fallback to the legacy HTTP + SSE transport when POST is rejected. Tool annotations (`readOnlyHint`, `destructiveHint`) become per-tool flags.
- `packages/editor/src/state/mcp-store.ts` stores server configs in local storage (`quantz.mcp.v1`), keeps one connection per server, and exposes status, tool toggles, refresh and `callTool`. `lib/mcp-runtime.ts` wraps it in the `AgentMcpBridge` interface.
- `runAgentTurn` in `packages/agent/src/loop.ts` asks the bridge for tools before each turn. Read-only modes (`Ask`, `Plan`, `Review`) only get tools marked read-only; the other modes get all enabled tools. MCP tools that are not read-only go through the same approval and permission checks as built-in destructive tools. Tool output returns to the model as a normal tool message.
- MCP tools are named `mcp__<server>__<tool>` and appear in Settings → Tool permissions with their own permission override.

## Data and storage

| Data | Where it lives |
| --- | --- |
| Workspace files (browser, no worker) | Origin Private File System, or a local folder chosen by the user in Chromium-based browsers |
| Workspace files (worker or desktop) | The machine that runs the worker, or the local disk for the desktop app |
| Conversations and settings (local) | IndexedDB and local storage in the browser profile or webview |
| Conversations, settings, vault blob (cloud) | Supabase tables `conversations`, `user_settings`, `vault_items` with row-level security, or the self-hosted API when signed in there |
| MCP server configs (URL, transport, headers, enabled tools) | Local storage key `quantz.mcp.v1` only; never synced to Quantz Cloud |
| Provider API keys | Encrypted vault (AES-256-GCM, passphrase-derived key). Desktop can unlock through the OS keychain. |
| GitHub token, Vercel token | Vault extra when a vault is unlocked; otherwise session memory |
| Checkpoints | Workspace-scoped storage managed by the editor |
| Worker device token | `~/.quantz-worker/worker.json` on the worker machine, mode `0600` |
| Self-hosted API data | SQLite file under `QUANTZ_API_DATA_DIR` (accounts, workspaces, hashed tokens, encrypted secrets, audit log, usage, checkpoints) |

### Cloud schema

`supabase/migrations/20261231000001_init.sql` creates:

- `profiles` — mirror of `auth.users`, filled by the `on_auth_user_created` trigger.
- `conversations` — `id` (client id, primary key), `user_id`, `title`, `pinned`, `data` (full conversation JSON), `updated_at` in epoch milliseconds.
- `user_settings` — one row per user with settings JSON.
- `vault_items` — one row per user with the vault ciphertext.

All four tables enable row-level security with policies on `auth.uid() = user_id`, and the `anon` role has no table privileges.

## Stateless proxy

`apps/api/vercel/api/proxy.js` accepts `POST /api/proxy` with `{ url, method?, headers?, body? }`.

- Only `https:` targets on the allowlist are accepted: OpenAI, Anthropic, Google Generative Language, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Cohere, Hugging Face, Cloudflare, plus `bedrock` and `bedrock-runtime` AWS host patterns. Anything else returns `400 target_not_allowed`.
- Credentials in the URL, non-443 ports and non-HTTPS URLs are rejected.
- Hop-by-hop, cookie, origin, referer and proxy headers are stripped; `accept-encoding: identity` is forced.
- Bodies over 4 MB are rejected. Upstream requests time out after 295 seconds.
- The upstream response is streamed back with its status and content type. Nothing is stored or logged.
- `GET` returns usage notes; `GET /api/health` returns `{ ok: true, service: "quantz-proxy" }`.

## Design constraints

- The editor must work without a server: local workspace, Free API and a direct worker need no Quantz account or API.
- Inference provider and execution machine stay separate; changing one must not force the other.
- No model download starts without explicit confirmation.
- The mode names `API Key Mode`, `Cloud Environment`, `Free API` and `Local AI Model` are stable product identifiers.
- Native dependencies are avoided where a pure implementation works (vault uses Web Crypto, SSE parsing is local, Open VSX client is a plain fetch client).
