import { RefreshCw } from 'lucide-react';
import { PageIntro } from '../components/PageIntro';
import { useHealthChecks, type HealthCheck, type HealthStatus } from '../lib/health';

const statusMeta: Record<HealthStatus, { label: string; dot: string; text: string }> = {
  checking: { label: 'Checking', dot: 'bg-faint', text: 'text-muted' },
  operational: { label: 'Operational', dot: 'bg-ok', text: 'text-ink' },
  degraded: { label: 'Degraded', dot: 'bg-warn', text: 'text-warn' },
  down: { label: 'Down', dot: 'bg-danger', text: 'text-danger' },
  unconfigured: { label: 'Not configured', dot: 'bg-faint/60', text: 'text-faint' },
};

function overall(checks: HealthCheck[]): { status: HealthStatus; label: string } {
  if (!checks.length || checks.some((c) => c.status === 'checking')) return { status: 'checking', label: 'Checking services' };
  const active = checks.filter((c) => c.status !== 'unconfigured');
  if (!active.length) return { status: 'unconfigured', label: 'No services configured' };
  if (active.some((c) => c.status === 'down')) return { status: 'down', label: 'A service is unreachable' };
  if (active.some((c) => c.status === 'degraded')) return { status: 'degraded', label: 'Some services are slow' };
  return { status: 'operational', label: 'All configured services respond' };
}

function hostOf(url: string): string {
  if (!url) return 'not set';
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function Status() {
  const { checks, running, lastRun, refresh } = useHealthChecks(60_000);
  const summary = overall(checks);
  const summaryMeta = statusMeta[summary.status];

  return (
    <>
      <PageIntro
        title="Service status"
        description="These checks run live in your browser against the services Quantz depends on. Latency is measured from your network, not from a dashboard."
      >
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="inline-flex items-center gap-2 text-[13px] text-ink">
            <span className={`h-1.5 w-1.5 rounded-full ${summaryMeta.dot}`} aria-hidden="true" />
            {summary.label}
          </span>
          <span className="font-mono text-[11px] text-faint">
            {lastRun ? `Checked ${new Date(lastRun).toLocaleTimeString()} · refreshes every 60 s` : 'Running checks…'}
          </span>
          <button type="button" onClick={() => void refresh()} disabled={running} className="btn-secondary btn-sm ml-auto">
            <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} aria-hidden="true" />
            {running ? 'Checking' : 'Check now'}
          </button>
        </div>
      </PageIntro>

      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-12">
          <div className="border-t border-line">
            {checks.map((check) => {
              const meta = statusMeta[check.status];
              return (
                <div key={check.id} className="grid gap-3 border-b border-line/70 py-5 sm:grid-cols-[1.2fr_1.4fr_auto] sm:items-center sm:gap-6">
                  <div>
                    <h2 className="text-[14px] font-medium text-ink">{check.name}</h2>
                    <p className="mt-0.5 text-[12.5px] text-muted">{check.detail}</p>
                  </div>
                  <div className="font-mono text-[11px] leading-relaxed text-faint">
                    <span className="block truncate">{hostOf(check.url)}</span>
                    {check.error ? <span className="mt-0.5 block text-danger/90">{check.error}</span> : null}
                  </div>
                  <div className="flex items-center gap-4 sm:justify-end">
                    {check.latencyMs != null && check.status !== 'unconfigured' ? (
                      <span className="font-mono text-[11.5px] text-muted">{check.latencyMs} ms</span>
                    ) : null}
                    <span className={`inline-flex min-w-[108px] items-center justify-end gap-2 text-[12.5px] ${meta.text}`}>
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dot}`} aria-hidden="true" />
                      {meta.label}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="mt-8 grid gap-6 text-[12.5px] leading-relaxed text-faint sm:grid-cols-2">
            <p>
              Checks use public endpoints only. They measure availability from your location: a failed check can come
              from your network, a firewall or the provider.
            </p>
            <p>
              Inference providers are not probed here because each request uses your own credentials or the shared
              anonymous queue. Provider errors appear in the editor when you send a message.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
