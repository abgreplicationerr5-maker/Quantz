import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUpRight, Download as DownloadIcon, RefreshCw, TerminalSquare } from 'lucide-react';
import { PageIntro } from '../components/PageIntro';
import { CodeBlock } from '../components/CodeBlock';
import {
  assetLabel,
  classifyAsset,
  formatBytes,
  formatDate,
  pickAssetForOs,
  useReleases,
  type AssetKind,
  type GitHubAsset,
} from '../lib/releases';
import { detectArch, detectOS, osLabel, type OsKey } from '../lib/platform';
import { SITE } from '../lib/site';

const groups: Array<{ kind: AssetKind; title: string; detail: string }> = [
  { kind: 'windows', title: 'Windows', detail: 'Windows 10 and 11 · x64' },
  { kind: 'macos', title: 'macOS', detail: 'Apple Silicon (arm64) · DMG' },
  { kind: 'linux', title: 'Linux', detail: 'x86-64 · AppImage and DEB' },
  { kind: 'worker', title: 'Quantz worker', detail: 'CLI worker for Linux, macOS and Windows' },
];

function AssetRow({ asset }: { asset: GitHubAsset }) {
  return (
    <a
      href={asset.browser_download_url}
      className="group flex items-center justify-between gap-4 border-b border-line-soft py-3 transition-colors hover:bg-raised/50"
    >
      <span className="min-w-0">
        <span className="block text-[13px] text-ink">{assetLabel(asset.name)}</span>
        <span className="block truncate font-mono text-[11px] text-faint">{asset.name}</span>
      </span>
      <span className="flex shrink-0 items-center gap-3">
        <span className="font-mono text-[11.5px] text-muted">{formatBytes(asset.size)}</span>
        <DownloadIcon className="h-3.5 w-3.5 text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
      </span>
    </a>
  );
}

export function Download() {
  const { state, releases, error, reload } = useReleases();
  const [os, setOs] = useState<OsKey>('unknown');
  const [arch, setArch] = useState<'arm64' | 'x64' | 'unknown'>('unknown');

  useEffect(() => {
    setOs(detectOS());
    void detectArch().then(setArch);
  }, []);

  const latest = releases.find((r) => !r.prerelease) || releases[0];
  const primary = useMemo(() => pickAssetForOs(latest, os, arch), [latest, os, arch]);
  const checksums = latest?.assets.find((a) => classifyAsset(a.name) === 'checksum');

  return (
    <>
      <PageIntro
        title="Download Quantz"
        description="Desktop installers for Windows, macOS and Linux, the worker CLI, and the browser editor. Every build is produced from this repository by GitHub Actions."
      >
        <p className="meta">
          {latest ? `Latest release ${latest.tag_name} · ${formatDate(latest.published_at)}` : state === 'ready' ? 'No releases published yet' : state === 'error' ? 'Release feed unavailable' : 'Checking the release feed…'}
        </p>
      </PageIntro>

      <section className="border-b border-line/70">
        <div className="site-container py-12 sm:py-14">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-7">
              {state === 'loading' ? (
                <div className="rounded-md border border-line bg-panel p-6">
                  <div className="h-4 w-40 animate-pulse rounded bg-raised" />
                  <div className="mt-3 h-9 w-64 animate-pulse rounded bg-raised" />
                  <div className="mt-3 h-3 w-72 animate-pulse rounded bg-raised" />
                </div>
              ) : state === 'error' ? (
                <div className="rounded-md border border-line bg-panel p-6">
                  <p className="text-[14px] font-medium text-ink">Could not load releases</p>
                  <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{error}</p>
                  <div className="mt-4 flex flex-wrap gap-2.5">
                    <button type="button" onClick={reload} className="btn-secondary btn-sm">
                      <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                      Try again
                    </button>
                    <a href={SITE.releasesUrl} target="_blank" rel="noreferrer" className="btn-quiet btn-sm">
                      View releases on GitHub
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ) : !latest ? (
                <div className="rounded-md border border-line bg-panel p-6">
                  <p className="text-[14px] font-medium text-ink">No release is published yet</p>
                  <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted">
                    Quantz installers appear here as soon as the release workflow finishes. Until then you can run the
                    browser editor or build from source below.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2.5">
                    <a href={SITE.ideUrl} className="btn-primary btn-sm">
                      Open in browser
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                    <a href={`${SITE.githubUrl}/actions`} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                      Build runs on GitHub
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              ) : primary ? (
                <div className="rounded-md border border-line bg-panel p-6">
                  <p className="font-mono text-[11px] text-faint">
                    {latest.tag_name} · {osLabel(os)}
                  </p>
                  <h2 className="mt-2 text-[21px] font-semibold tracking-[-0.02em] text-ink">Quantz for {osLabel(os)}</h2>
                  <a href={primary.browser_download_url} className="btn-primary mt-4 h-10 px-4 text-[13.5px]">
                    <DownloadIcon className="h-4 w-4" aria-hidden="true" />
                    Download {assetLabel(primary.name)}
                    <span className="font-mono text-[11.5px] font-normal text-accent-ink/70">{formatBytes(primary.size)}</span>
                  </a>
                  <p className="mt-3 font-mono text-[11px] text-faint">{primary.name}</p>
                  <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-line/70 pt-4 text-[12.5px] text-muted">
                    {checksums ? (
                      <a href={checksums.browser_download_url} className="text-link">
                        SHA-256 checksums
                      </a>
                    ) : null}
                    <a href={latest.html_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-link">
                      Release notes
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </a>
                    <Link to="/docs/installation" className="text-link">
                      Installation guide
                    </Link>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-line bg-panel p-6">
                  <p className="font-mono text-[11px] text-faint">{latest.tag_name}</p>
                  <h2 className="mt-2 text-[19px] font-semibold tracking-[-0.02em] text-ink">No installer matched this platform automatically</h2>
                  <p className="mt-1.5 max-w-xl text-[13px] leading-relaxed text-muted">
                    Pick a build from the full list below, or open the browser editor.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2.5">
                    <a href={latest.html_url} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                      Open release page
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                    <a href={SITE.ideUrl} className="btn-quiet btn-sm">
                      Open in browser
                      <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                    </a>
                  </div>
                </div>
              )}

              <div className="mt-6 flex flex-wrap items-center gap-2.5">
                <a href={SITE.ideUrl} className="btn-secondary btn-sm">
                  Open the browser IDE
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
                <Link to="/changelog" className="btn-quiet btn-sm">
                  Changelog
                </Link>
                <Link to="/status" className="btn-quiet btn-sm">
                  Service status
                </Link>
              </div>
            </div>

            <div className="lg:col-span-5">
              <h2 className="text-[13.5px] font-medium text-ink">System requirements</h2>
              <dl className="mt-3 border-t border-line text-[13px]">
                {[
                  ['Windows', 'Windows 10 or 11, x64. Microsoft Edge WebView2 runtime.'],
                  ['macOS', 'macOS 11 or later on Apple Silicon (arm64). Intel Macs can use the browser IDE or build from source.'],
                  ['Linux', 'x86-64 with WebKitGTK 4.1. AppImage or DEB.'],
                  ['Browser IDE', 'A current Chromium, Firefox or Safari browser. Chromium-based browsers can also open local folders directly.'],
                ].map(([label, value]) => (
                  <div key={label} className="grid grid-cols-[92px_1fr] gap-3 border-b border-line-soft py-3">
                    <dt className="font-mono text-[11.5px] text-muted">{label}</dt>
                    <dd className="leading-relaxed text-muted">{value}</dd>
                  </div>
                ))}
              </dl>
              <p className="mt-4 text-[12.5px] leading-relaxed text-faint">
                Desktop builds are unsigned unless signing credentials are configured in the repository. Verify the
                SHA-256 checksum of every download.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* All assets */}
      <section className="border-b border-line/70">
        <div className="site-container py-12 sm:py-14">
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">All release assets</h2>
            {latest ? <span className="font-mono text-[11px] text-faint">{latest.tag_name}</span> : null}
          </div>

          {state === 'ready' && latest ? (
            <div className="mt-6 grid gap-x-10 gap-y-8 md:grid-cols-2">
              {groups.map((group) => {
                const assets = latest.assets.filter((a) => classifyAsset(a.name) === group.kind);
                return (
                  <div key={group.kind}>
                    <div className="flex items-baseline justify-between border-b border-line pb-2">
                      <h3 className="text-[13px] font-medium text-ink">{group.title}</h3>
                      <span className="font-mono text-[11px] text-faint">{group.detail}</span>
                    </div>
                    {assets.length ? (
                      assets.map((asset) => <AssetRow key={asset.id} asset={asset} />)
                    ) : (
                      <p className="border-b border-line-soft py-3 text-[12.5px] text-faint">No asset for this platform in {latest.tag_name}.</p>
                    )}
                  </div>
                );
              })}
              {latest.assets.filter((a) => classifyAsset(a.name) === 'other' || classifyAsset(a.name) === 'checksum').length ? (
                <div className="md:col-span-2">
                  <div className="flex items-baseline justify-between border-b border-line pb-2">
                    <h3 className="text-[13px] font-medium text-ink">Checksums and other files</h3>
                  </div>
                  {latest.assets
                    .filter((a) => classifyAsset(a.name) === 'other' || classifyAsset(a.name) === 'checksum')
                    .map((asset) => (
                      <AssetRow key={asset.id} asset={asset} />
                    ))}
                </div>
              ) : null}
            </div>
          ) : (
            <p className="mt-4 max-w-xl text-[13px] leading-relaxed text-muted">
              {state === 'loading'
                ? 'Loading the asset list from GitHub…'
                : state === 'error'
                  ? 'The asset list could not be loaded. Use the release page on GitHub.'
                  : 'Assets appear here after the first release is published.'}
            </p>
          )}
        </div>
      </section>

      {/* Worker */}
      <section className="border-b border-line/70 bg-panel/30">
        <div className="site-container py-12 sm:py-14">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="flex items-center gap-2 text-[20px] font-semibold tracking-[-0.02em] text-ink">
                <TerminalSquare className="h-5 w-5 text-accent" aria-hidden="true" />
                Quantz worker
              </h2>
              <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-muted">
                The worker turns a Linux, macOS or Windows machine into a Quantz environment. It handles files,
                terminals, builds, Git, tests and local model inference. It connects outbound, so no ports need to be
                opened.
              </p>
              <ul className="mt-5 space-y-2 text-[13px] leading-relaxed text-muted">
                <li className="flex gap-2.5">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Pair with a short-lived code from the editor.
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Revoke a device at any time from Cloud Environments.
                </li>
                <li className="flex gap-2.5">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Works with a self-hosted relay, or directly over a WebSocket for local use.
                </li>
              </ul>
              <Link to="/docs/cloud" className="mt-5 inline-flex text-[13px] text-link">
                Worker and cloud environment guide
              </Link>
            </div>
            <div className="space-y-4 lg:col-span-7">
              <CodeBlock
                filename="Linux and macOS — install latest release"
                code={`curl -fsSL ${SITE.rawBase}/scripts/install-worker.sh | sh
quantz-worker --version`}
              />
              <CodeBlock
                filename="Windows PowerShell — install latest release"
                code={`irm ${SITE.rawBase}/scripts/install-worker.ps1 | iex
quantz-worker --version`}
              />
              <CodeBlock
                filename="Start a direct worker for local use"
                code={`quantz-worker serve --listen 127.0.0.1:8790 --token "$(openssl rand -hex 24)" --workspace ~/projects`}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Build from source */}
      <section>
        <div className="site-container py-12 sm:py-14">
          <div className="grid gap-10 lg:grid-cols-12">
            <div className="lg:col-span-5">
              <h2 className="text-[20px] font-semibold tracking-[-0.02em] text-ink">Build from source</h2>
              <p className="mt-3 max-w-md text-[13.5px] leading-relaxed text-muted">
                The repository is a Node workspace plus a Go worker and a Tauri 2 desktop shell. Node 20 or later, Go
                1.24 or later and Rust are enough for a local build. The desktop app compiles with the Tauri CLI.
              </p>
              <div className="mt-5 flex flex-wrap gap-2.5">
                <a href={SITE.githubUrl} target="_blank" rel="noreferrer" className="btn-secondary btn-sm">
                  Repository
                  <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
                <Link to="/docs/installation" className="btn-quiet btn-sm">
                  Installation guide
                </Link>
              </div>
            </div>
            <div className="lg:col-span-7">
              <CodeBlock
                filename="Terminal"
                code={`git clone https://github.com/${SITE.repo}.git
cd Quantz
npm install
npm run build:website && npm run build:web

# worker
cd apps/worker && go build -o bin/quantz-worker ./cmd/quantz-worker

# desktop renderer (the installers are built by the Tauri release workflow)
npm run build:desktop`}
              />
            </div>
          </div>
        </div>
      </section>
    </>
  );
}
