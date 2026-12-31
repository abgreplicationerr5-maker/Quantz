import { Link } from 'react-router-dom';
import { ArrowUpRight } from 'lucide-react';
import { QuantzMark } from './Logo';
import { LICENSE, SITE } from '../lib/site';

const columns: Array<{ title: string; items: Array<{ label: string; to?: string; href?: string }> }> = [
  {
    title: 'Product',
    items: [
      { label: 'Download', to: '/download' },
      { label: 'Browser IDE', href: SITE.ideUrl },
      { label: 'Changelog', to: '/changelog' },
      { label: 'Releases', to: '/releases' },
      { label: 'Service status', to: '/status' },
    ],
  },
  {
    title: 'Developers',
    items: [
      { label: 'Documentation', to: '/docs' },
      { label: 'Installation', to: '/docs/installation' },
      { label: 'Providers', to: '/docs/providers' },
      { label: 'Architecture', to: '/docs/architecture' },
      { label: 'Source on GitHub', href: SITE.githubUrl },
    ],
  },
  {
    title: 'Project',
    items: [
      { label: 'Account', to: '/account' },
      { label: 'Privacy policy', to: '/privacy' },
      { label: 'Terms of use', to: '/terms' },
      { label: 'Report an issue', href: SITE.issuesUrl },
    ],
  },
];

export function Footer() {
  return (
    <footer className="hairline mt-auto bg-panel">
      <div className="site-container py-12">
        <div className="grid gap-10 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div className="max-w-xs">
            <div className="flex items-center gap-2 text-ink">
              <QuantzMark className="h-[20px] w-[20px] text-accent" />
              <span className="text-[14.5px] font-semibold tracking-[-0.02em]">Quantz</span>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-muted">
              A code editor for your cloud workspaces, your models and your infrastructure.
            </p>
            <p className="meta mt-4">Version {SITE.version} · {LICENSE} License</p>
          </div>

          {columns.map((col) => (
            <div key={col.title}>
              <h3 className="text-[12.5px] font-medium text-ink">{col.title}</h3>
              <ul className="mt-3 space-y-2">
                {col.items.map((item) => (
                  <li key={item.label}>
                    {item.to ? (
                      <Link to={item.to} className="text-[13px] text-muted transition-colors hover:text-ink">
                        {item.label}
                      </Link>
                    ) : (
                      <a
                        href={item.href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[13px] text-muted transition-colors hover:text-ink"
                      >
                        {item.label}
                        <ArrowUpRight className="h-3 w-3 text-faint" aria-hidden="true" />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-12 flex flex-col gap-2 border-t border-line/70 pt-5 text-[12px] text-faint sm:flex-row sm:items-center sm:justify-between">
          <p>Quantz is free software. Use it with your own keys and your own machines.</p>
          <p className="font-mono text-[11px]">Desktop · Browser · Worker · Self-hosted</p>
        </div>
      </div>
    </footer>
  );
}
