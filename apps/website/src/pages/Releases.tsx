import { ArrowUpRight, RefreshCw } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PageIntro } from '../components/PageIntro';
import { assetLabel, formatBytes, formatDate, useReleases } from '../lib/releases';
import { SITE } from '../lib/site';

export function Releases() {
  const { state, releases, error, reload } = useReleases();

  return (
    <>
      <PageIntro
        title="Releases"
        description="Every published build of Quantz with its installers, worker binaries, checksums and notes. The list is read directly from GitHub."
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="meta">{state === 'ready' ? `${releases.length} published ${releases.length === 1 ? 'release' : 'releases'}` : state === 'error' ? 'Release feed unavailable' : 'Loading releases…'}</span>
          <a href={SITE.releasesUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-[12.5px] text-link">
            Releases on GitHub
            <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
          </a>
        </div>
      </PageIntro>

      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-12">
          {state === 'loading' ? (
            <div className="space-y-4">
              {[0, 1].map((i) => (
                <div key={i} className="rounded-md border border-line bg-panel p-6">
                  <div className="h-4 w-24 animate-pulse rounded bg-raised" />
                  <div className="mt-3 h-6 w-64 animate-pulse rounded bg-raised" />
                  <div className="mt-4 h-3 w-full max-w-xl animate-pulse rounded bg-raised" />
                </div>
              ))}
            </div>
          ) : state === 'error' ? (
            <div className="max-w-xl rounded-md border border-line bg-panel p-6">
              <h2 className="text-[15px] font-medium text-ink">Could not load releases</h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{error}</p>
              <button type="button" onClick={reload} className="btn-secondary btn-sm mt-4">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Try again
              </button>
            </div>
          ) : releases.length === 0 ? (
            <div className="max-w-xl rounded-md border border-line bg-panel p-6">
              <h2 className="text-[15px] font-medium text-ink">No releases have been published yet</h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                Published releases and their downloadable assets will appear here. You can watch the build workflow in
                the repository until then.
              </p>
              <a href={`${SITE.githubUrl}/actions`} target="_blank" rel="noreferrer" className="btn-secondary btn-sm mt-4">
                View build runs
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          ) : (
            <div className="space-y-10">
              {releases.map((release) => (
                <article key={release.id} className="grid gap-6 lg:grid-cols-12">
                  <header className="lg:col-span-3">
                    <p className="font-mono text-[12px] text-ink">{release.tag_name}</p>
                    <p className="mt-1 font-mono text-[11px] text-faint">{formatDate(release.published_at || release.created_at)}</p>
                    {release.prerelease ? <p className="mt-1.5 font-mono text-[11px] text-warn">Pre-release</p> : null}
                    {release.name && release.name !== release.tag_name ? (
                      <h2 className="mt-2 text-[15px] font-medium leading-snug tracking-[-0.01em] text-ink">{release.name}</h2>
                    ) : null}
                    <a href={release.html_url} target="_blank" rel="noreferrer" className="mt-3 inline-flex items-center gap-1 text-[12.5px] text-link">
                      GitHub release
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </a>
                  </header>

                  <div className="lg:col-span-9">
                    {release.body ? (
                      <div className="prose-q border-t border-line/70 pt-5">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{release.body}</ReactMarkdown>
                      </div>
                    ) : (
                      <p className="border-t border-line/70 pt-5 text-[13px] text-faint">No release notes were attached to this tag.</p>
                    )}

                    {release.assets.length ? (
                      <div className="mt-7">
                        <h3 className="text-[12.5px] font-medium text-ink">Assets</h3>
                        <div className="mt-2 border-t border-line">
                          {release.assets.map((asset) => (
                            <a
                              key={asset.id}
                              href={asset.browser_download_url}
                              className="flex items-center justify-between gap-4 border-b border-line-soft py-2.5 text-[13px] transition-colors hover:bg-raised/50"
                            >
                              <span className="min-w-0">
                                <span className="block truncate font-mono text-[11.5px] text-ink">{asset.name}</span>
                                <span className="block text-[11.5px] text-faint">{assetLabel(asset.name)}</span>
                              </span>
                              <span className="shrink-0 font-mono text-[11px] text-muted">{formatBytes(asset.size)}</span>
                            </a>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </>
  );
}
