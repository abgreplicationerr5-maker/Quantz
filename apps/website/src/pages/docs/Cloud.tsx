import { DocHeader, DocSection } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';

export function Cloud() {
  return (
    <article>
      <DocHeader
        title="Cloud environments"
        description="Quantz treats compute as something you connect, not something it buys for you. Workers run on machines you own or rent, and managed Linux workspaces use your Vercel Sandbox account when configured."
      />

      <DocSection title="What an environment is">
        <p>
          An environment is a workspace-scoped machine that runs project code. The editor sends structured requests to
          it: read and write files, open terminal sessions, execute commands, run Git operations, search code, and
          download or serve local models. The same protocol works over a direct WebSocket and over a relay.
        </p>
        <ul>
          <li><strong>Quantz worker</strong> — a Go binary for Linux, macOS and Windows. Recommended for everyday use.</li>
          <li><strong>Direct connection</strong> — the worker listens on an address you choose (for example <code>127.0.0.1:8790</code>) and accepts an explicit token. Good for local machines and trusted networks.</li>
          <li><strong>Relay connection</strong> — the worker dials out to a relay, and the editor talks to the same relay. No inbound ports are needed.</li>
          <li><strong>Vercel Sandbox</strong> — managed Linux workspaces created in your own Vercel account.</li>
        </ul>
      </DocSection>

      <DocSection title="Pair a worker from the editor">
        <ol>
          <li>Open <strong>Cloud Environments</strong> in the activity bar and choose <strong>Add environment</strong>.</li>
          <li>Enter a name. Quantz creates a short-lived pairing code (valid for ten minutes) tied to your account and workspace.</li>
          <li>On the machine that will run the code, run the worker enrollment command with that code.</li>
          <li>The worker exchanges the code once for a device ID and device token. Only a hash of the token is stored on the relay.</li>
          <li>The worker connects outbound to the relay. The environment appears with its operating system, CPU, memory, GPU, free storage, installed toolchains, latency and current workloads.</li>
          <li>Revoke the device at any time from the environment list. The token stops working immediately.</li>
        </ol>
      </DocSection>

      <CodeBlock
        filename="Pair a worker with a self-hosted API"
        code={`# 1. Create a pairing code in Cloud Environments, then:
quantz-worker enroll \\
  --api https://api.example.com \\
  --code "$PAIRING_CODE" \\
  --name "build-box"

# Prints a device ID and device token once. Keep the token on that machine.

# 2. Connect through the relay
quantz-worker connect \\
  --relay wss://api.example.com/relay \\
  --token "$QUANTZ_DEVICE_TOKEN" \\
  --workspace ~/projects \\
  --name "build-box"`}
      />

      <CodeBlock
        className="mt-4"
        filename="Direct worker for a local machine"
        code={`quantz-worker serve \\
  --listen 127.0.0.1:8790 \\
  --token "$(openssl rand -hex 24)" \\
  --workspace ~/projects

# In the editor: Add environment → Direct WebSocket
# URL: ws://127.0.0.1:8790   Token: the value you generated`}
      />

      <DocSection title="Worker CLI">
        <table>
          <thead>
            <tr>
              <th>Command</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><code>quantz-worker serve</code></td>
              <td>Listen for editor connections. Flags: <code>--listen</code>, <code>--token</code>, <code>--workspace</code>, <code>--data-dir</code>, <code>--llama-server</code>.</td>
            </tr>
            <tr>
              <td><code>quantz-worker connect</code></td>
              <td>Dial out to a relay. Flags: <code>--relay</code>, <code>--token</code>, <code>--workspace</code>, <code>--name</code>, <code>--data-dir</code>, <code>--llama-server</code>.</td>
            </tr>
            <tr>
              <td><code>quantz-worker enroll</code></td>
              <td>Exchange a pairing code for a device token. Flags: <code>--api</code>, <code>--code</code>, <code>--name</code>.</td>
            </tr>
            <tr>
              <td><code>quantz-worker doctor</code></td>
              <td>Report Go runtime, workspace directory, detected tools (git, node, python, cargo, go, docker, llama-server) and permissions.</td>
            </tr>
            <tr>
              <td><code>quantz-worker version</code></td>
              <td>Print the worker version and protocol version.</td>
            </tr>
          </tbody>
        </table>
        <p>Run <code>quantz-worker help</code> for the exact flag list of your build.</p>
      </DocSection>

      <DocSection title="What the worker protects">
        <ul>
          <li>Every file operation is resolved inside the configured workspace directory. Paths that escape it are rejected.</li>
          <li>Clients must present the worker token or a relay session. Pairing codes expire and can be used once.</li>
          <li>Device tokens are revocable; revoking a device drops its relay connection.</li>
          <li>The worker only opens outbound connections in relay mode. No listening port is exposed to the internet.</li>
          <li>Commands run with the permissions of the user that started the worker. Run it as a dedicated user if you need stronger isolation.</li>
        </ul>
      </DocSection>

      <DocSection title="Cloud Environment AI mode">
        <p>
          With <code>Cloud Environment</code> selected in the composer, the agent&apos;s tools run on the connected
          workspace. Searches, test runs, builds and diagnostics happen next to the code, and the agent can read the
          real output before it proposes the next change. The model itself is still the provider or local model you
          selected for that workspace.
        </p>
        <p>
          Background tasks continue on the worker when you close the desktop window or browser tab. Reopen the editor
          and reconnect to see the agent activity, terminal output and pending checkpoints.
        </p>
      </DocSection>

      <DocSection title="Managed Linux workspaces with Vercel Sandbox">
        <p>
          If you configure your own Vercel credentials for Quantz, you can create ephemeral Linux workspaces without
          installing the worker anywhere. Quantz never provisions paid infrastructure silently: creation is always an
          explicit action that shows the resource configuration and that billing goes through your Vercel account.
        </p>
        <p>Server-side environment variables for the operator:</p>
        <ul>
          <li><code>VERCEL_TOKEN</code> — a Vercel access token that can create sandboxes.</li>
          <li><code>VERCEL_TEAM_ID</code> — the team that owns the project.</li>
          <li><code>VERCEL_PROJECT_ID</code> — the project sandboxes are associated with.</li>
        </ul>
        <p>Supported lifecycle actions: create, start, suspend, restore, snapshot, delete. Optional auto-suspend after an idle period and a monthly spending cap are configured per workspace.</p>
        <h3>Development templates</h3>
        <p>
          Templates describe the base image and the first commands to run. Available presets: Ubuntu/Debian base, Node.js,
          Python, Rust, C and C++, Go, Java, web development, full-stack, embedded development, operating system
          development, and custom container images.
        </p>
        <p>
          macOS and Windows environments are not offered as a managed service. Connect a Mac or Windows machine with the
          Quantz worker, or use a cloud provider you already pay for.
        </p>
      </DocSection>

      <DocSection title="Relay endpoints (self-hosted)">
        <p>
          The self-hosted API in <code>apps/api</code> provides the pairing and relay endpoints. These are the same
          endpoints the editor calls.
        </p>
        <table>
          <thead>
            <tr>
              <th>Endpoint</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><code>POST /v1/workers/pairing</code></td><td>Create a short-lived pairing code. Requires a user session.</td></tr>
            <tr><td><code>POST /v1/workers/enroll</code></td><td>Exchange a pairing code for a device ID and token. No session needed.</td></tr>
            <tr><td><code>GET /v1/workers</code></td><td>List devices for the signed-in user with last-seen times.</td></tr>
            <tr><td><code>DELETE /v1/workers/:id</code></td><td>Revoke a device.</td></tr>
            <tr><td><code>WS /relay</code></td><td>WebSocket relay. Workers use <code>role=worker</code>, editors use <code>role=client</code>.</td></tr>
          </tbody>
        </table>
        <p>
          See <a href="/docs/architecture">Architecture and self-hosting</a> for environment variables and Docker Compose.
        </p>
      </DocSection>
    </article>
  );
}
