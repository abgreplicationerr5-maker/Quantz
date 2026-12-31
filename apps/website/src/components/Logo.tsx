import { Link } from 'react-router-dom';

/**
 * Quantz mark: a geometric Q. A single-weight ring with a square-cut diagonal tail
 * that breaks the silhouette at the lower right. Works from 16px to large sizes.
 */
export function QuantzMark({ className = 'h-[22px] w-[22px]', title }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={className} fill="none" role={title ? 'img' : undefined} aria-hidden={title ? undefined : true} aria-label={title}>
      {title ? <title>{title}</title> : null}
      <circle cx="15" cy="15" r="9.4" stroke="currentColor" strokeWidth="4.4" />
      <path d="M21.4 21.4 28.6 28.6" stroke="currentColor" strokeWidth="4.4" strokeLinecap="butt" />
    </svg>
  );
}

export function QuantzLogo({ to = '/', className = '' }: { to?: string; className?: string }) {
  return (
    <Link
      to={to}
      aria-label="Quantz home"
      className={`inline-flex items-center gap-2 rounded-[3px] py-1 text-ink transition-opacity hover:opacity-90 ${className}`}
    >
      <QuantzMark className="h-[22px] w-[22px] text-accent" />
      <span className="text-[15.5px] font-semibold tracking-[-0.025em]">Quantz</span>
    </Link>
  );
}
