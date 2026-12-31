import { Link } from 'react-router-dom';
import { DocHeader, DocSection } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';
import { SITE } from '../../lib/site';

export function Installation() {
  return (
    <article>
      <DocHeader
        title="Installation"
        description="Install the desktop app, open the browser IDE, add a worker, or run Quantz from source. None of these steps require a Quantz subscription."
      />

      <DocSection title="Desktop application">
        <p>
          Installers are attached to every published release. The download page detects your operating system and
          links to the matching file. If you prefer to choose manually, open the{' '}
          <Link to="/releases">releases page</Link>.
        </p>
        <table>
          <thead>
            <tr>
              <th>Platform</th>
              <th>Format</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Windows 10 / 11</td>
              <td><code>.msi</code>, <code>.exe</code></td>
              <td>x64. The installer includes the WebView2 bootstrapper requirement check.</td>
            </tr>
            <tr>
              <td>macOS (Apple Silicon)</td>
              <td><code>.dmg</code></td>
              <td>Built for Apple Silicon (<code>aarch64-apple-darwin</code>).</td>
            </tr>
            <tr>
              <td>macOS (Intel)</td>
              <td><code>.dmg</code></td>
              <td>Built for Intel Macs (<code>x86_64-apple-darwin</code>).</td>
            </tr>
            <tr>
              <td>Linux x86-64</td>
              <td><code>.AppImage</code>, <code>.deb</code>, <code>.rpm</code></td>
              <td>Needs WebKitGTK 4.1. On Debian or Ubuntu: <code>libwebkit2gtk-4.1-0</code>.</td>
            </tr>
          </tbody>
        </table>
        <p>
          Release builds are unsigned unless signing credentials are added to the repository secrets. Verify the
          SHA-256 checksum of every file against <code>SHA256SUMS.txt</code> from the same release before you run it.
        </p>
      </DocSection>

      <CodeBlock
        filename="Verify a download"
        code={`# Linux
sha256sum -c SHA256SUMS.txt --ignore-missing

# macOS
shasum -a 256 -c SHA256SUMS.txt --ignore-missing

# Windows PowerShell
Get-FileHash .\\Quantz_0.1.0_x64-setup.exe -Algorithm SHA256`}
      />

      <DocSection title="Browser IDE">
        <p>
          The browser IDE is a static application and shares its frontend with the desktop app. Open it at{' '}
          <a href={SITE.ideUrl} target="_blank" rel="noreferrer">
            {SITE.ideUrl.replace('https://', '')}
          </a>
          . No account is needed to edit files locally.
        </p>
        <ul>
          <li>
            <strong>Browser workspace:</strong> files are stored in the Origin Private File System of your browser. They
            stay on that device and survive reloads.
          </li>
          <li>
            <strong>Open a local folder:</strong> in Chromium-based browsers, use the folder picker to grant access to a
            directory on disk. Edits are written back to those files.
          </li>
          <li>
            <strong>Connect a worker:</strong> add a worker endpoint in Cloud Environments to get terminals, builds,
            Git and local model inference in the browser.
          </li>
        </ul>
        <p>
          Browsers cannot start native processes. Without a connected worker, terminal tabs show the connection and
          pairing steps instead of a shell.
        </p>
      </DocSection>

      <DocSection title="Quantz worker">
        <p>
          The worker is a single Go binary for Linux, macOS and Windows. It handles file operations, PTY terminals,
          command execution, Git, code search and local model downloads inside a workspace directory.
        </p>
      </DocSection>

      <div className="mt-4 space-y-4">
        <CodeBlock
          filename="Linux and macOS"
          code={`curl -fsSL ${SITE.rawBase}/scripts/install-worker.sh | sh
quantz-worker version`}
        />
        <CodeBlock
          filename="Windows PowerShell"
          code={`irm ${SITE.rawBase}/scripts/install-worker.ps1 | iex
quantz-worker version`}
        />
        <CodeBlock
          filename="Build with Go"
          code={`cd apps/worker
go build -o bin/quantz-worker ./cmd/quantz-worker
./bin/quantz-worker version`}
        />
      </div>

      <DocSection title="Run from source">
        <p>
          Prerequisites: Node.js 20 or later (Node 22.5 or later for the self-hosted API), Go 1.24 or later, and Rust
          stable with the Tauri 2 prerequisites for desktop builds (WebKitGTK 4.1 on Linux, Xcode command line tools on
          macOS, MSVC build tools on Windows).
        </p>
      </DocSection>

      <CodeBlock
        className="mt-4"
        filename="Development"
        code={`git clone https://github.com/${SITE.repo}.git
cd Quantz
npm install

cp .env.example .env.local        # fill in the values you need

npm run dev                       # browser IDE (Vite prints the local URL)
npm run dev:website               # website      → http://localhost:5174
npm run dev:desktop               # desktop renderer (use Tauri for the shell)

npm run dev -w @quantz/api        # self-hosted API + relay → http://localhost:8787

npm run typecheck
npm test`}
      />

      <DocSection title="Checks before you start">
        <p>
          <code>npm run check</code> runs type checks and unit tests for every workspace package. <code>go test ./...</code>{' '}
          inside <code>apps/worker</code> runs the worker tests. The release workflow runs the same checks before it
          builds installers.
        </p>
        <p>
          Next: <Link to="/docs/providers">configure an AI provider</Link>, or{' '}
          <Link to="/docs/cloud">pair a worker</Link>.
        </p>
      </DocSection>
    </article>
  );
}
