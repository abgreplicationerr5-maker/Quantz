# Development guide

## Requirements

| Tool | Version | Needed for |
| --- | --- | --- |
| Node.js | 20 or newer (22.5 or newer for `apps/api`) | everything except the worker |
| npm | 10 or newer | npm workspaces |
| Go | 1.22 or newer | `apps/worker` |
| Rust | 1.77.2 or newer | `apps/desktop` |
| Tauri 2 system libraries | see below | `apps/desktop` |
| `llama-server` from llama.cpp | current | Local AI Model mode |
| Git | any recent | worker Git operations, cloning |

Linux libraries for the Tauri shell: `libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `patchelf`, `rpm`. On macOS install Xcode command line tools; on Windows install the MSVC build tools and WebView2 (included in Windows 10/11).

## Install and configure

```sh
git clone https://github.com/abgreplicationerr5-maker/Quantz.git
cd Quantz
npm install
cp .env.example .env.local
```

Every variable in `.env.example` is optional for local work:

- Leave Supabase empty to use only local storage and the self-hosted server tab.
- Set `VITE_QUANTZ_PROXY_URL=https://quantz-api.vercel.app/api/proxy` for browser API Key Mode through the hosted proxy, or point it at your own deployment.
- Set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` to test Quantz Cloud sign-in and sync.
- Set `VITE_QUANTZ_API_URL` to a self-hosted API to pre-fill the server URL.

Vite loads `.env.local` from the app directory. Pass variables on the command line or copy the file into `apps/web/` and `apps/website/` if your Vite setup does not pick up the root file.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Browser IDE with Vite on `http://localhost:5173` (host `0.0.0.0`) |
| `npm run dev:website` | Website on `http://localhost:5174` |
| `npm run dev:desktop` | Vite dev server for the desktop frontend on port 1420 |
| `npm run build` | Builds website, web IDE and desktop frontend |
| `npm run build:website` | Website production build to `apps/website/dist` |
| `npm run build:web` | Web IDE production build to `apps/web/dist` |
| `npm run build:desktop` | Desktop frontend production build to `apps/desktop/dist` |
| `npm run typecheck` | `tsc --noEmit` in every workspace that defines it |
| `npm test` | Vitest suites of all workspaces that define `test` |
| `npm run test:worker` | `go test ./...` in `apps/worker` |
| `npm run lint` | ESLint over the repository |
| `npm run check` | `typecheck` then `test` |

The web IDE build bundles Monaco and its language workers (~17 MB in `dist`). On a machine with 4 GB of RAM set a larger heap:

```sh
NODE_OPTIONS=--max-old-space-size=3000 npm run build:web
```

The build prints a chunk-size warning for the main bundle. That is expected for a self-contained editor.

## Running the full local stack

Four processes cover every feature:

```sh
# 1. Self-hosted API with SQLite (terminal 1)
QUANTZ_API_SECRET="$(openssl rand -hex 32)" QUANTZ_DEV_EMAIL=true npm run dev -w @quantz/api
# listens on http://localhost:8787, data in apps/api/data/quantz.sqlite

# 2. Browser IDE (terminal 2)
VITE_QUANTZ_API_URL=http://localhost:8787 VITE_QUANTZ_PROXY_URL=https://quantz-api.vercel.app npm run dev
# http://localhost:5173

# 3. Worker serving a test workspace directly (terminal 3)
go build -o apps/worker/bin/quantz-worker ./apps/worker/cmd/quantz-worker
./apps/worker/bin/quantz-worker serve --listen 127.0.0.1:8790 --token dev-token --workspace /tmp/quantz-dev

# 4. Optional: website with links to the local IDE
VITE_IDE_URL=http://localhost:5173 npm run dev:website
```

In the IDE, open **Cloud & Environments → Add environment**, enter `ws://127.0.0.1:8790` and `dev-token`, and connect. For the relay path, save `http://localhost:8787` as the server, register an account (the verification code is returned because `QUANTZ_DEV_EMAIL=true`), create a pairing code in the Paired worker tab, then run `quantz-worker enroll --api http://localhost:8787 --code CODE` and `quantz-worker connect --relay ws://localhost:8787/relay`.

### Testing AI modes locally

| Mode | What you need |
| --- | --- |
| `API Key Mode` | A provider key entered in Models & Keys. Without a vault passphrase it lasts for the session. |
| `Free API` | Nothing. Choose Free API in the composer, pick AI Horde, pick a model. Anonymous requests work; expect queues. |
| `Local AI Model` | A connected worker started with `--llama-server /path/to/llama-server` (or `QUANTZ_LLAMA_SERVER`). Download a small GGUF from the Models panel and load it. |
| `Cloud Environment` | A connected worker or environment. |

AI Horde and Hugging Face are reached directly from the editor; they send permissive CORS headers. Provider hosts that block browser origins go through the proxy.

## Tests and checks

```sh
npx vitest run packages/shared packages/providers packages/ai packages/agent packages/git packages/inference packages/environments packages/extensions packages/database
npx vitest run packages/editor
npx vitest run apps/api
cd apps/worker && go test ./...
npx tsc --noEmit -p packages/editor/tsconfig.json
```

Each package keeps tests next to the source in `src/__tests__`. The editor suite includes inline edit text splicing (`packages/editor/src/__tests__/inline.test.ts`).

CI runs typecheck, Vitest, Go tests, and builds of website, web IDE and desktop frontend in `.github/workflows/ci.yml`.

## Desktop development

```sh
npm run dev:desktop                  # Vite on :1420; open http://localhost:1420 in a browser
npm run tauri:dev -w @quantz/desktop # full Tauri dev window (needs Rust and Tauri deps)
npm run tauri:build -w @quantz/desktop
```

- `apps/desktop/src-tauri/tauri.conf.json` sets the bundle targets (`all`), icons, window defaults and security capabilities.
- Rust commands in `src-tauri/src` provide native file operations, PTY, keychain and window controls. See [apps/desktop/README.md](../apps/desktop/README.md) for the command list and events.
- Icons live in `apps/desktop/src-tauri/icons`. `tauri.conf.json` points at `icons/32x32.png`, `icons/128x128.png`, `icons/128x128@2x.png`, `icons/icon.icns` and `icons/icon.ico`.
- Updater artifacts are disabled (`createUpdaterArtifacts: false`) so unsigned CI builds succeed. Signed auto-updates are not configured; add a Tauri updater overlay with your own signing key and release endpoint if you need them.

Builds are unsigned. Set your own signing and notarization credentials in CI to remove OS warnings.

## Supabase schema changes

1. Add a new SQL file under `supabase/migrations/` with a timestamped name.
2. Always enable RLS on new tables and add policies for `auth.uid() = user_id`.
3. Grant privileges to `authenticated` only; never grant table access to `anon`.
4. Apply locally or to your project with the Supabase SQL editor, `supabase db push`, or directly through a Postgres connection.

The initial migration is `supabase/migrations/20261231000001_init.sql`.

## Release process

`.github/workflows/release.yml` runs on tags that match `v*`:

1. **Worker builds** — cross-compiles `apps/worker` with `CGO_ENABLED=0` for `linux/amd64`, `linux/arm64`, `darwin/amd64`, `darwin/arm64` and `windows/amd64`. Assets are named `quantz-worker-<os>-<arch>` with `.exe` for Windows, plus a checksums file.
2. **Desktop builds** — builds the desktop frontend and the Tauri bundles on Linux, Windows and macOS, and uploads the installers.
3. **Release** — publishes a GitHub Release for the tag with the worker binaries and desktop installers as assets.

Tag a release from `main`:

```sh
git tag v0.1.0
git push origin v0.1.0
```

The install scripts `scripts/install-worker.sh` and `scripts/install-worker.ps1` download the `quantz-worker-<os>-<arch>` asset from the latest GitHub Release, so a new release needs no script change.

## Website and browser IDE deployment

- **Website** — `apps/website` builds to static files. `apps/website/vercel.json` routes every path to `index.html` for client-side routing. Build variables: `VITE_IDE_URL`, `VITE_WEBSITE_URL`, `VITE_GITHUB_REPO`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
- **Browser IDE** — `apps/web` builds to static files with base `/`. Build variables: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_QUANTZ_PROXY_URL`, optional `VITE_QUANTZ_API_URL`.
- **Proxy** — `apps/api/vercel` is deployed as its own Vercel project. Its functions are plain CommonJS files and need no build step.

## Code map for common tasks

| Task | Where to look |
| --- | --- |
| Add a provider | `packages/shared` (ids), `packages/providers/src/registry.ts`, `packages/providers/src/adapters`, proxy allowlist only if needed |
| Change chat behavior | `packages/editor/src/lib/chat.ts`, `packages/editor/src/components/ChatPanel.tsx`, `packages/editor/src/state/chat-store.ts` |
| Change agent tools | `packages/agent/src/tools.ts`, `packages/agent/src/loop.ts`, `packages/editor/src/lib/agent-runtime.ts` |
| Change inline edit | `packages/editor/src/components/EditorArea.tsx` (`submitInlinePrompt`), `packages/editor/src/lib/selection.ts`, `packages/agent/src/patch.ts` |
| Change worker commands | `apps/worker/internal/worker`, `packages/shared/src/protocol.ts` |
| Change editor layout or panels | `packages/editor/src/components`, `packages/editor/src/state/app-store.ts` |
| Change design tokens or primitives | `packages/ui/src`, `packages/editor/src/styles.css` |
| Change API endpoints | `apps/api/src/routes-auth.ts`, `apps/api/src/routes-cloud.ts`, `apps/api/src/relay.ts` |
| Change the website | `apps/website/src/pages`, `apps/website/src/lib/site.ts` |

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| `FATAL ERROR: Ineffective mark-compacts near heap limit` during `npm run build` | Run `NODE_OPTIONS=--max-old-space-size=3000 npm run build:web` |
| `node:sqlite` import error in the API | Use Node.js 22.5 or newer |
| API returns CORS errors in the browser | Add the editor origin to `QUANTZ_ALLOWED_ORIGINS` (default `*`) and restart |
| Vite answers 403 for a preview hostname | Start Vite with `__VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS=<exact hostname>` |
| `quantz-worker serve` connects but the terminal says no runtime | The editor must have the environment in `Active` state; reconnect from Cloud & Environments |
| Local AI Model cannot load a model | `llama-server` was not found. Pass `--llama-server /path/to/llama-server` or set `QUANTZ_LLAMA_SERVER`. Run `quantz-worker doctor`. |
| Free API request stays queued | AI Horde volunteers are busy. Pick a model with fewer queued jobs or retry later. |
| Tauri build fails on Linux | Install the WebKitGTK and GTK development packages listed in [apps/desktop/README.md](../apps/desktop/README.md) |
| `cargo` missing | The desktop shell builds only in an environment with Rust 1.77.2 or newer; CI installs it for release builds |
