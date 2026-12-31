import { cn } from './primitives';

/**
 * Quantz mark: an open ring with a diagonal tail that sits outside the ring's gap.
 * The silhouette is built from three strokes only, so it stays crisp at 16 px and at 1024 px.
 */
export function QuantzMark({ className, title = 'Quantz' }: { className?: string; title?: string }) {
  return (
    <svg viewBox="0 0 24 24" role="img" aria-label={title} className={cn('shrink-0', className)} fill="none">
      <title>{title}</title>
      <path
        d="M15.06 16.2A6.6 6.6 0 1 1 17.54 11.92"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="butt"
      />
      <path d="M15.95 16.25L21.1 21.4" stroke="currentColor" strokeWidth="2.5" strokeLinecap="square" />
    </svg>
  );
}

export function QuantzLogo({
  className,
  markClassName,
  showWordmark = true,
  onClick,
}: {
  className?: string;
  markClassName?: string;
  showWordmark?: boolean;
  onClick?: () => void;
}) {
  const content = (
    <>
      <span className="inline-flex text-accent">
        <QuantzMark className={cn('h-[18px] w-[18px]', markClassName)} />
      </span>
      {showWordmark && <span className="text-[14px] font-semibold tracking-[-0.025em] text-ink">Quantz</span>}
    </>
  );
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className={cn('inline-flex items-center gap-2 rounded px-1 py-0.5 transition-colors duration-fast hover:bg-hover', className)}
      >
        {content}
      </button>
    );
  }
  return <span className={cn('inline-flex items-center gap-2', className)}>{content}</span>;
}
