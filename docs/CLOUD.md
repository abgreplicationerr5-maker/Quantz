# Quantz Cloud and the browser IDE

This guide covers the hosted pieces: the website, the browser IDE, Quantz Cloud accounts with Supabase, and the optional connections to GitHub and Vercel. Worker setup for local machines is in [SELF_HOSTING.md](SELF_HOSTING.md#worker-without-relay-direct).

## URLs

| Service | URL |
| --- | --- |
| Website | https://quantz-website.vercel.app |
| Browser IDE | https://quantz-ide.vercel.app |
| Stateless provider proxy | https://quantz-api.vercel.app (`/api/health`, `/api/proxy`) |
| Repository | https://github.com/abgreplicationerr5-maker/Quantz |
| Releases | https://github.com/abgreplicationerr5-maker/Quantz/releases |

## Browser IDE workspaces

The browser IDE is local-first. It needs no account to edit files, run Free API chat or connect a worker.

- **Default workspace.** Stored in the browser with the Origin Private File System (OPFS). It survives reloads in the same browser profile.
- **Local folder.** In Chromium-based browsers you can open a local folder directly from the IDE or in the File menu. The browser grants access to that folder.
- **Worker workspace.** Connect a worker (see below). The explorer, editor saves, terminal, Git, search, tasks and local models then use the worker's file system and tools instead of the browser.
- **Conversations and settings.** Stored locally in IndexedDB/local storage. When you sign in to Quantz Cloud they also sync to your account (see below).

Quantz Cloud syncs conversations, settings and the encrypted vault blob only. Workspace files, source code and terminal output never go to Quantz Cloud.

## Connect a worker from the browser IDE

### Direct WebSocket (worker and browser on the same machine or network)

1. On the worker machine:

   ```sh
   quantz-worker serve --listen 127.0.0.1:8790 --token "YOUR_TOKEN" --workspace ~/projects
   ```

2. In the IDE, open **Cloud & Environments**, choose **Add environment**, and keep the **Worker address** tab.
3. Enter the URL (`ws://127.0.0.1:8790`), the token, and an optional name. Choose **Add & connect**.
4. When the card shows **Active**, the explorer switches to the worker workspace. Open a terminal with `Ctrl+`` ` ``. The terminal is a real PTY on the worker.

A browser page served over HTTPS can reach `ws://127.0.0.1:8790` on the same machine because loopback is treated as a trustworthy origin in current browsers. For a worker on another machine use TLS (`wss://`) or a relay.

### Relay (through a Quantz API server)

Relay connections need a self-hosted Quantz API and a signed-in editor session. Run the API from [SELF_HOSTING.md](SELF_HOSTING.md), then:

1. Open **Cloud & Environments → Quantz server (self-hosted API)**, save your server URL, and sign in or register.
2. Open the **Paired worker** tab and create a pairing code.
3. On the worker machine run `quantz-worker enroll --api <URL> --code <CODE> --name "build-box"`, then `quantz-worker connect --workspace ~/projects`.
4. Back in the editor the device appears online; choose **Connect**.

You can also set `VITE_QUANTZ_API_URL` when building the web IDE to pre-fill the server URL.

## Quantz Cloud accounts

Quantz Cloud uses Supabase Auth and Postgres.

### Set up the Supabase project

1. Create a Supabase project.
2. Open the SQL editor and run the contents of [`supabase/migrations/20261231000001_init.sql`](../supabase/migrations/20261231000001_init.sql). With the Supabase CLI you can also use `supabase db push`.
3. The migration creates `profiles`, `conversations`, `user_settings` and `vault_items`, enables row-level security on all four, adds policies for `auth.uid() = user_id`, and adds the `on_auth_user_created` trigger that fills `profiles`.
4. In Authentication settings, enable email sign-up. Email and password sign-in works without OAuth providers.
5. Optional: enable "Continue with GitHub". Create a GitHub OAuth App at <https://github.com/settings/applications/new> with these values:
   - **Homepage URL**: `https://quantz-ide.vercel.app`
   - **Authorization callback URL**: `https://YOUR-PROJECT.supabase.co/auth/v1/callback`

   Then turn on the GitHub provider in Supabase (Authentication → Providers → GitHub) with the client ID and secret, or update it from a terminal with a Supabase personal access token (<https://supabase.com/dashboard/account/tokens>):

   ```sh
   SUPABASE_ACCESS_TOKEN=sbp_... \
   SUPABASE_PROJECT_REF=YOUR-PROJECT \
   GITHUB_OAUTH_CLIENT_ID=... \
   GITHUB_OAUTH_CLIENT_SECRET=... \
   ./scripts/configure-github-oauth.sh
   ```

   In Authentication → URL Configuration, set the Site URL to `https://quantz-ide.vercel.app` and add `https://quantz-ide.vercel.app/**` and `https://quantz-website.vercel.app/**` to the redirect URLs. The editor reads Supabase's public auth settings, so the GitHub button stays disabled with a short hint until the provider is enabled.
6. Copy the project URL and the publishable/anon key into the build environment:

   ```sh
   VITE_SUPABASE_URL=https://YOUR-PROJECT.supabase.co
   VITE_SUPABASE_ANON_KEY=YOUR_ANON_KEY
   ```

   The website's `/account` page and the web IDE read the same two variables. The anon key is safe in the browser because row-level security protects rows; never put the service role key in a frontend variable.

For local development against Supabase CLI you can run `supabase start` and apply the migration with `supabase db reset`.

### What syncs

| Data | Local copy | Cloud copy |
| --- | --- | --- |
| Conversations (messages, steps, usage, title, pinned, branch) | IndexedDB key `conversations` | `conversations` row per conversation (`data` holds the conversation JSON, `updated_at` in epoch ms) |
| Editor settings | Local storage | `user_settings` row (`data`) |
| Encrypted vault blob | Device storage / keychain hint | `vault_items` row (`ciphertext`) |
| Workspace files, source code, terminal state | Workspace storage | Never uploaded |
| API keys in plaintext | Only in memory while unlocked | Never uploaded |

Sync runs with a short debounce after changes while you are signed in. A failure never blocks editing; the local copy stays authoritative. Deleting a conversation locally deletes its cloud row as well (cascaded on account deletion by the foreign key).

### Sign in and sign out

In the web IDE or desktop app choose the account button in the title bar (or **Sign in / Account** in the activity bar). The Account dialog has two tabs:

- **Quantz Cloud** — email and password sign in or account creation with Supabase, plus **Continue with GitHub** when the GitHub provider is enabled. On success the dialog shows your account card, a `Quantz Cloud` badge and a **Sign out** button.
- **Self-hosted server** — register or sign in against a Quantz API (see [SELF_HOSTING.md](SELF_HOSTING.md)), or use **Continue with GitHub** when the API has `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` set. The callback URL is `${QUANTZ_PUBLIC_URL}/v1/auth/github/callback`.

Signing out clears the active cloud session. Local conversations stay on the device.

## MCP servers

The agent can call tools from remote Model Context Protocol (MCP) servers. Add them in **Settings → MCP servers**.

1. Choose **Add MCP server**.
2. Enter a name (optional), the server URL and, if needed, request headers (one `Name: Value` per line, for example `Authorization: Bearer …`). Leave transport on **Auto-detect** unless the server needs a fixed one.
3. Choose **Add and connect**. Quantz opens an MCP session (Streamable HTTP first, legacy HTTP + SSE as a fallback), lists the tools and shows them in the card.
4. Use the switches to disable a server or single tools. **Tool permissions** lists each MCP tool with `Default`, `Allow`, `Ask` and `Deny`.

How MCP tools run:

- Tool names sent to the model look like `mcp__<server>__<tool>` (for example `mcp__deepwiki__ask_wiki_question`).
- `Ask`, `Plan` and `Review` offer only tools the server marks read-only (`readOnlyHint`). `Edit`, `Agent` and `Debug` offer all enabled tools.
- MCP tools that are not marked read-only ask for approval unless the tool permission is `Allow` or the agent is in Full auto mode. MCP tools can act on external services, not only inside the workspace.
- Enabled servers reconnect automatically before an agent turn when they are not connected yet. Connection errors stay in the server card and never block the chat.

Public examples that allow browser requests:

| Server | URL |
| --- | --- |
| DeepWiki | `https://mcp.deepwiki.com/mcp` |
| Microsoft Learn | `https://learn.microsoft.com/api/mcp` |
| Context7 | `https://mcp.context7.com/mcp` |

Server URLs, headers and tool switches are stored only in local storage (`quantz.mcp.v1`) on this device. They are not synced to Quantz Cloud. Remote servers must allow requests from the IDE origin (CORS). stdio MCP servers are not supported.

## Encrypted vault

Provider keys and the optional GitHub and Vercel tokens live in the vault.

- **Set a passphrase.** The Models & Keys panel asks for a vault passphrase when none exists. The passphrase derives the AES-256-GCM key; the server stores only ciphertext.
- **Unlock.** In a session, the chat panel and Models & Keys show an inline unlock prompt when a key is needed. The desktop app can store an auto-unlock secret in the OS keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service). If the keychain is unavailable, the editor falls back to the encrypted vault.
- **Without a vault.** Keys added while no vault is set live in memory for the session only. They are gone after reload.
- **Forgot passphrase.** The ciphertext cannot be decrypted without it. Create a new vault and add the keys again.

## Free API mode

`Free API` needs no key and no account. Open the mode menu in the chat composer, choose **Free API**, then pick a provider and model in the model picker.

| Provider | Notes |
| --- | --- |
| AI Horde | Uses `https://oai.aihorde.net/v1`. The catalog shows community-hosted models with worker counts, queue length, context window and capability badges. Anonymous use works; queues can be long at busy times. |
| Gradio Spaces | Public Hugging Face Spaces called through `@gradio/client`. A sleeping Space may take time to wake. |
| Custom Free Endpoint | An OpenAI-compatible base URL that needs no key. |
| Puter | Uses the Puter.js chat interface when available on the page. |

Free API prompts are handled by community volunteers or the third-party host you select. Do not send secrets you would not share with those hosts. If a request fails with a queue or rate error, retry or choose another model.

## Local AI Model mode

`Local AI Model` requires a connected worker (or the desktop app with a local runtime) and `llama-server` from llama.cpp.

1. On the worker machine, make `llama-server` available on `PATH`, pass `--llama-server /path/to/llama-server` to `quantz-worker serve`, or set `QUANTZ_LLAMA_SERVER`.
2. In the editor open **Models & Keys → Local models**. When a worker is active the panel shows its OS, CPU, memory and installed models.
3. Use a recommended model or **Search Hugging Face** for GGUF repositories. Open a repository to list its GGUF files with quantization, size and SHA-256.
4. Choose **Download…** to open the confirmation dialog. It shows repository, file, quantization, size in bytes, target machine and a memory estimate for the context length. Nothing downloads until you confirm.
5. The download runs on the worker with progress, pause, resume and cancel. The worker verifies SHA-256 when the download completes.
6. Load the model. The worker starts `llama-server` on loopback and health-checks it. Select **Local AI Model** in the chat composer and pick the model.

The selected weights answer. There is no fallback to a hosted API.

## Connect GitHub

The Source Control panel has a GitHub section.

1. Create a personal access token on GitHub with `repo` scope.
2. Paste it in **Connect GitHub**. The token is validated against the GitHub API and shows the signed-in account.
3. When a vault is unlocked the token is saved in the vault extra; otherwise it lasts for the session.
4. Use the repository list to clone, or paste a repository URL in the clone form. Git operations on a connected environment use the worker's `git` binary and credentials.

`packages/git/src/pr.ts` provides helpers that turn an issue into a task with a branch name, pull request title and pull request body. Creating a pull request itself still happens on GitHub with your own token.

## Connect Vercel

The Deployments panel talks to the Vercel REST API directly with a token you provide.

1. Create a Vercel token in your Vercel account settings.
2. Open **Deployments**, paste the token and connect. The token is kept in the vault extra when unlocked, otherwise in session memory.
3. The panel shows your Vercel user and projects with their deployments.
4. To deploy, choose a project, read its recent deployments, open a deployment in Vercel, or copy the `npx vercel deploy --prod` command and run it in a terminal on the connected environment.

## Data boundaries

| You use | Data leaves your device to |
| --- | --- |
| Local workspace, no AI | Nothing |
| `API Key Mode` | The provider whose key you selected (directly or through the proxy, which does not store payloads) |
| `Free API` | AI Horde, the Gradio Space or the custom endpoint |
| `Local AI Model` | Nothing outside your worker |
| Quantz Cloud sign-in | Your Supabase project (conversations, settings, encrypted vault blob, profile) |
| Self-hosted server sign-in | Your Quantz API |
| Worker via relay | Your Quantz API relay (frames pass through unchanged and are not stored) |
| MCP tool call | The MCP server you call (tool name, arguments and its response) |

## Limits

- Managed Vercel Sandbox environments exist in `packages/environments/src/vercel-sandbox.ts` and need `VERCEL_TOKEN`, `VERCEL_TEAM_ID` and `VERCEL_PROJECT_ID`. Without these, connect a worker.
- Cloud accounts require your Supabase project configuration. A build without `VITE_SUPABASE_URL` shows a notice in the Account dialog and only offers the self-hosted server tab.
- Desktop installers are unsigned.
- The browser IDE has no local shell or Git without a connected worker. Connect a worker (direct or relay) or use the desktop app for terminal, Git, tasks, databases and local models.
- MCP support covers remote servers over Streamable HTTP and legacy HTTP + SSE. Local stdio servers are not supported, and each server must allow browser requests (CORS).
