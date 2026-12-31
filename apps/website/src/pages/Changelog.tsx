import { ArrowUpRight, RefreshCw } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { PageIntro } from '../components/PageIntro';
import { formatDate, useReleases } from '../lib/releases';
import { SITE } from '../lib/site';

export function Changelog() {
  const { state, releases, error, reload } = useReleases();

  return (
    <>
      <PageIntro
        title="Changelog"
        description="What changed in each release of Quantz, taken from the published GitHub releases. Nothing is written here by hand."
      />
      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-14">
          {state === 'loading' ? (
            <p className="text-[13px] text-muted">Loading releases from GitHub…</p>
          ) : state === 'error' ? (
            <div className="max-w-xl rounded-md border border-line bg-panel p-6">
              <h2 className="text-[15px] font-medium text-ink">Could not load the changelog</h2>
              <p className="mt-1.5 text-[13px] text-muted">{error}</p>
              <button type="button" onClick={reload} className="btn-secondary btn-sm mt-4">
                <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                Try again
              </button>
            </div>
          ) : releases.length === 0 ? (
            <div className="max-w-xl rounded-md border border-line bg-panel p-6">
              <h2 className="text-[15px] font-medium text-ink">No published releases yet</h2>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                The changelog starts with the first tagged release. Until then, follow development on GitHub.
              </p>
              <a href={SITE.githubUrl} target="_blank" rel="noreferrer" className="btn-secondary btn-sm mt-4">
                Open the repository
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          ) : (
            <div className="max-w-3xl">
              {releases.map((release, index) => (
                <article key={release.id} className={`grid gap-4 pb-12 sm:grid-cols-[140px_1fr] sm:gap-8 ${index < releases.length - 1 ? 'mb-12 border-b border-line/70' : ''}`}>
                  <div>
                    <p className="font-mono text-[12px] text-ink">{release.tag_name}</p>
                    <p className="mt-1 font-mono text-[11px] text-faint">{formatDate(release.published_at || release.created_at)}</p>
                    {release.prerelease ? <p className="mt-1.5 font-mono text-[11px] text-warn">Pre-release</p> : null}
                  </div>
                  <div>
                    <h2 className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                      {release.name || release.tag_name}
                    </h2>
                    {release.body ? (
                      <div className="prose-q mt-3">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{release.body}</ReactMarkdown>
                      </div>
                    ) : (
                      <p className="mt-2 text-[13px] text-faint">No notes were attached to this release.</p>
                    )}
                    <a href={release.html_url} target="_blank" rel="noreferrer" className="mt-4 inline-flex items-center gap-1 text-[12.5px] text-link">
                      Compare and download on GitHub
                      <ArrowUpRight className="h-3 w-3" aria-hidden="true" />
                    </a>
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
