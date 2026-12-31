import { DocHeader, DocSection } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';
import { SITE } from '../../lib/site';

const envRows: Array<[string, string, string]> = [
  ['VITE_SUPABASE_URL', 'Website, web IDE', 'Supabase project URL for accounts and cloud sync.'],
  ['VITE_SUPABASE_ANON_KEY', 'Website, web IDE', 'Publishable Supabase key. Safe for the browser; RLS protects data.'],
  ['VITE_QUANTZ_API_URL', 'Web IDE', 'Base URL of a self-hosted API for worker pairing, relay and sync.'],
  ['VITE_IDE_URL', 'Website', 'URL of the browser IDE used by "Open in browser" links.'],
  ['VITE_GITHUB_REPO', 'Website', 'owner/repo used for releases and links.'],
  ['QUANTZ_API_SECRET', 'API', 'Signs session tokens and derives encryption keys for secrets at rest. Required in production.'],
  ['QUANTZ_API_DATA_DIR', 'API', 'Directory for the SQLite database file.'],
  ['QUANTZ_ALLOWED_ORIGINS', 'API', 'Comma-separated browser origins allowed to call the API, or *.'],
  ['GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET', 'API', 'Optional GitHub OAuth app for "Sign in with GitHub".'],
  ['RESEND_API_KEY', 'API', 'Optional Resend key for verification and password reset email.'],
  ['QUANTZ_RELAY_URL', 'Worker', 'Relay WebSocket URL (ws:// or wss://).'],
  ['QUANTZ_LLAMA_SERVER', 'Worker', 'Path to llama-server for Local AI Model mode.'],
  ['VERCEL_TOKEN / VERCEL_TEAM_ID / VERCEL_PROJECT_ID', 'API', 'Optional credentials for managed Vercel Sandbox environments.'],
];

export function Architecture() {
  return (
    <article>
      <DocHeader
        title="Architecture and self-hosting"
        description="Quantz is a monorepo with a shared editor frontend, a Tauri desktop shell, a self-hostable API and relay, a Go worker and Supabase migrations. You can run any part yourself."
      />

      <DocSection title="How a request moves">
        <ul>
          <li>
            <strong>Editor → model provider.</strong> With <code>API Key Mode</code>, provider adapters build the
            provider-specific request. Requests go directly when the provider allows browser origins; otherwise they go
            through the stateless proxy or a direct worker. With <code>Local AI Model</code>, the request goes to
            llama-server on the worker. With <code>Free API</code>, it goes to AI Horde, a Gradio Space or your custom
            endpoint.
          </li>
          <li>
            <strong>Editor → worker.</strong> File, terminal, Git, search and build requests use the worker JSON
            protocol over a WebSocket: either direct or through the relay. The relay pairs one worker connection with
            one or more editor connections for the same device.
          </li>
          <li>
            <strong>Editor → Quantz API.</strong> Accounts, workspaces, synced settings, encrypted vault blobs, secrets,
            usage and device pairing use the REST API. The hosted deployment can use Supabase Auth and Postgres; the
            self-hosted API stores the same records in SQLite.
          </li>
          <li>
            <strong>Transcripts and checkpoints.</strong> Conversations and checkpoints live with your workspace data.
            AI edits take snapshots before they write, so you can restore an earlier state offline.
          </li>
        </ul>
      </DocSection>

      <CodeBlock
        filename="Runtime shape"
        code={`Browser IDE (static) ─┐
                      ├─ shared editor frontend ── provider adapters ── model providers
Desktop (Tauri 2) ────┘            │
                                   ├── /api/proxy (stateless, allowlisted) ── providers that block CORS
                                   ├── REST ── Quantz API (SQLite) or Supabase (Postgres + RLS)
                                   └── WebSocket ── relay or direct ── quantz-worker
                                                                          ├─ files, PTYs, exec, git, grep
                                                                          ├─ Postgres queries (pgx)
                                                                          └─ GGUF downloads + llama-server`}
      />

      <DocSection title="Applications and packages">
        <table>
          <thead>
            <tr>
              <th>Path</th>
              <th>Role</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><code>apps/website</code></td><td>Public website: homepage, download center, docs, releases, changelog, status, account, legal.</td></tr>
            <tr><td><code>apps/web</code></td><td>Browser IDE shell. Static build; no server-side state.</td></tr>
            <tr><td><code>apps/desktop</code></td><td>Tauri 2 shell (Rust) around the same editor frontend: native menus, dialogs, PTY bridge, keychain and window controls.</td></tr>
            <tr><td><code>apps/api</code></td><td>Node HTTP API with SQLite storage, WebSocket relay, pairing, encrypted secrets, plus the stateless proxy function deployed on Vercel.</td></tr>
            <tr><td><code>apps/worker</code></td><td>Go worker binary for Linux, macOS and Windows.</td></tr>
            <tr><td><code>packages/editor</code></td><td>Editor application: layout, Monaco, panels, chat composer, agent UI, checkpoints, themes.</td></tr>
            <tr><td><code>packages/providers</code></td><td>Adapters for the 19 providers, SSE parsing, tool calls, reasoning, model catalogs and capability inference.</td></tr>
            <tr><td><code>packages/ai</code></td><td>Vault encryption, free inference clients, mode definitions, usage and limits.</td></tr>
            <tr><td><code>packages/inference</code></td><td>Hugging Face catalog, GGUF parsing, quantization and hardware-fit planning.</td></tr>
            <tr><td><code>packages/agent</code></td><td>Agent loop, tools, permissions, patch application, codebase index and @ references.</td></tr>
            <tr><td><code>packages/environments</code></td><td>Worker client, direct and relay transports, Vercel Sandbox client.</td></tr>
            <tr><td><code>packages/shared</code></td><td>Domain types, worker protocol and utilities shared by every package.</td></tr>
            <tr><td><code>supabase</code></td><td>Migrations, row-level security policies and database functions for a Supabase deployment.</td></tr>
            <tr><td><code>infrastructure</code></td><td>Docker Compose, Dockerfiles and reverse-proxy sample for self-hosting.</td></tr>
          </tbody>
        </table>
      </DocSection>

      <DocSection title="Hosted deployment">
        <ul>
          <li><strong>Vercel</strong> hosts the static website and browser IDE, plus the stateless provider proxy function.</li>
          <li><strong>Supabase</strong> provides accounts, Postgres and sync for the hosted deployment. Every table is protected by row-level security.</li>
          <li><strong>GitHub Releases</strong> stores desktop installers, worker binaries and SHA-256 checksums. GitHub Actions builds them from tagged commits.</li>
          <li><strong>Vercel Sandbox</strong> is optional and only used with the operator&rsquo;s own Vercel credentials.</li>
        </ul>
        <p>
          The proxy is deliberately narrow: it accepts only POST requests to an allowlist of provider API hosts, forwards
          headers and body, streams the response and stores nothing.
        </p>
      </DocSection>

      <DocSection title="Self-hosting">
        <h3>1. API and relay</h3>
        <p>
          The API needs Node.js 22.5 or later for the built-in SQLite module. Set at least{' '}
          <code>QUANTZ_API_SECRET</code> and <code>QUANTZ_ALLOWED_ORIGINS</code>.
        </p>
      </DocSection>

      <CodeBlock
        filename="Run the API without Docker"
        code={`npm install
export QUANTZ_API_SECRET="$(openssl rand -hex 32)"
export QUANTZ_API_DATA_DIR=./data
export QUANTZ_ALLOWED_ORIGINS="https://your-ide.example.com"
npm run start -w @quantz/api

# Health check
curl -s http://localhost:8787/health`}
      />

      <CodeBlock
        className="mt-4"
        filename="Or with Docker Compose"
        code={`cd infrastructure
cp .env.example .env      # set QUANTZ_API_SECRET and origins
docker compose up -d --build
docker compose logs -f api`}
      />

      <DocSection title="2. Worker">
        <p>
          Build or download the worker, then connect it to your relay. Use the pairing code from the browser IDE
          (pointed at your API through <code>VITE_QUANTZ_API_URL</code>) to enroll it.
        </p>
      </DocSection>

      <CodeBlock
        filename="Enroll and connect"
        code={`quantz-worker enroll --api https://api.example.com --code "$PAIRING_CODE" --name "gpu-box"
quantz-worker connect --relay wss://api.example.com/relay --token "$DEVICE_TOKEN" --workspace /srv/projects`}
      />

      <DocSection title="3. Website and browser IDE">
        <p>
          Both are static Vite builds. Set the <code>VITE_*</code> variables at build time and serve <code>dist/</code>{' '}
          with SPA fallback to <code>index.html</code>.
        </p>
      </DocSection>

      <CodeBlock
        filename="Build static apps"
        code={`VITE_IDE_URL=https://ide.example.com \\
VITE_GITHUB_REPO=${SITE.repo} \\
npm run build:website

VITE_SUPABASE_URL=https://your-project.supabase.co \\
VITE_SUPABASE_ANON_KEY=... \\
VITE_QUANTZ_API_URL=https://api.example.com \\
npm run build:web`}
      />

      <DocSection title="4. Supabase (optional)">
        <p>
          Create a Supabase project, enable email authentication, and apply the SQL files in{' '}
          <code>supabase/migrations</code> in order. They create the schema, indexes, row-level security policies and
          the <code>worker_enroll</code> function used for device pairing. Put the project URL and publishable key in
          the frontend environment, and the service-role key only in server-side environments.
        </p>
      </DocSection>

      <DocSection title="Environment variables">
        <table>
          <thead>
            <tr>
              <th>Variable</th>
              <th>Used by</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            {envRows.map(([name, used, purpose]) => (
              <tr key={name}>
                <td className="font-mono text-[12px] text-ink">{name}</td>
                <td className="whitespace-nowrap">{used}</td>
                <td>{purpose}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DocSection>

      <DocSection title="Security model">
        <ul>
          <li>Provider keys are encrypted on the device. Synced vault entries are ciphertext only.</li>
          <li>Secrets manager values are encrypted at rest by the API and masked in every list response. Revealing a value is an explicit action that writes an audit event.</li>
          <li>Files that look like credentials are excluded from AI context and indexing, and credential-shaped strings are redacted before requests leave the editor.</li>
          <li>Worker file access is confined to the workspace root. Pairing codes expire; device tokens are hashed and revocable.</li>
          <li>Destructive operations and external publication require explicit approval unless you enable full autonomy for a task.</li>
        </ul>
      </DocSection>

      <DocSection title="Contributing">
        <p>
          Issues and pull requests are welcome at{' '}
          <a href={SITE.githubUrl} target="_blank" rel="noreferrer">
            github.com/{SITE.repo}
          </a>
          . Read <code>CONTRIBUTING.md</code> and <code>SECURITY.md</code> before you open a pull request.
        </p>
      </DocSection>
    </article>
  );
}
