# Contributing to Quantz

Thanks for helping. This guide keeps changes small, reviewable and easy to test.

## Before you start

- Open an issue for large changes (new provider, protocol change, new panel) before you write code.
- For security problems, do not open a public issue. Follow [SECURITY.md](SECURITY.md).
- Read [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) first.

## Set up

Requirements:

- Node.js 20 or newer (22.5 or newer for `apps/api`, which uses `node:sqlite`)
- npm 10 or newer (the repo uses npm workspaces)
- Go 1.22 or newer for `apps/worker`
- Rust 1.77.2 or newer plus Tauri 2 system libraries for `apps/desktop` (see [apps/desktop/README.md](apps/desktop/README.md))

```sh
npm install
cp .env.example .env.local   # fill in only what you need
npm run dev                  # browser IDE on http://localhost:5173
```

You can work without any cloud account. Free API, a direct worker and local files work with an empty `.env.local`.

## Rules

- **No placeholders.** Do not merge mock data, fake buttons, sample statistics or "coming soon" paths. If a feature is not ready, leave it out.
- **No secrets in git.** Provider keys belong in the in-app vault. Server secrets belong in environment variables. Never commit `.env*` files other than the examples.
- **Keep modes exact.** The AI mode names `API Key Mode`, `Cloud Environment`, `Free API` and `Local AI Model` are part of the product contract. Do not rename them.
- **Separate inference from execution.** A change to where a model runs must not assume a specific workspace, and a change to the workspace must not assume a specific provider.
- **Worker protocol changes are two-sided.** Update `packages/shared/src/protocol.ts`, `apps/worker/internal/protocol`, and the tests in the same pull request.
- **Database changes ship as migrations.** Put Supabase changes in a new file under `supabase/migrations/` with RLS policies and grants. Put self-hosted API changes in `apps/api/src/db.ts` with a safe `create table if not exists` path.
- **Design system.** Use tokens and primitives from `packages/ui` and the CSS variables in `packages/editor/src/styles.css`. Do not hard-code colors that belong to a theme token. Follow the existing dark graphite look; do not add gradient hero cards, pill soup or decorative emojis.
- **Dependencies.** Use a library only if the repository already uses it, or if the pull request explains why the standard library is not enough.

## Checks

Run the smallest set that covers your change before you open a pull request:

```sh
npm run typecheck                 # every workspace
npx vitest run packages/<name>    # one package's unit tests
npx vitest run apps/api           # API tests
npm run test:worker               # Go tests
npm run build:web                 # web IDE production build
npm run build:website             # website production build
```

Set `NODE_OPTIONS=--max-old-space-size=3000` if the web IDE build runs out of memory on a small machine. `npm test` runs every workspace suite and `npm run check` runs typecheck plus tests.

## Pull requests

1. Keep one topic per pull request. Split refactors from behavior changes.
2. Describe what changed, how you tested it, and what you could not test.
3. Add or update tests for logic you change. UI-only changes do not need new test files; a screenshot or a short recording helps review.
4. Update documentation when you change a command, environment variable, endpoint, protocol frame or AI mode behavior.
5. Make sure the check suite passes and no new warnings appear in the browser console.

## Commit messages

Use a short imperative subject and, when useful, a body that explains why:

```text
Add Cerebras model catalog refresh

The provider added new models; refresh on key save so the picker does not
show a stale list until reload.
```

## Code style

- TypeScript is strict. Avoid `any`; use `unknown` and narrow it.
- React components use function components and hooks. Clean up listeners, timers and Monaco/xterm instances in effects.
- Keep modules focused. Pure logic goes in `packages/*`, UI wiring goes in `packages/editor`.
- Prefer clear names over comments. Use comments for constraints and reasons, not for restating code.
- Match the existing formatting (2 spaces, single quotes, trailing commas in multi-line lists).

## Adding a provider

1. Add the provider id and metadata in `packages/shared` and `packages/providers/src/registry.ts`.
2. Add or extend an adapter in `packages/providers/src/adapters`, reusing `openai-compat.ts` when the API is OpenAI-compatible.
3. Add capability flags (tools, vision, reasoning, context window) and catalog loading.
4. Add the provider to the key form in `ModelsPanel` and to the proxy allowlist only if browser CORS requires it.
5. Add tests for request building, SSE parsing and error mapping.

## License

By contributing you agree that your contributions are licensed under the MIT license in [LICENSE](LICENSE).
