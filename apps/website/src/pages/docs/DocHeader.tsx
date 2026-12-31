import type { ReactNode } from 'react';

export function DocHeader({ title, description }: { title: string; description?: string }) {
  return (
    <header className="mb-8 border-b border-line/70 pb-7">
      <h1 className="text-balance text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] text-ink sm:text-[36px]">{title}</h1>
      {description ? <p className="mt-3 max-w-2xl text-pretty text-[14.5px] leading-relaxed text-muted">{description}</p> : null}
    </header>
  );
}

export function DocSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-10 border-t border-line/70 pt-7 first:mt-0 first:border-t-0 first:pt-0">
      <h2 className="text-[19px] font-semibold tracking-[-0.015em] text-ink">{title}</h2>
      <div className="prose-q mt-3">{children}</div>
    </section>
  );
}
