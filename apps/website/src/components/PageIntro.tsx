import type { ReactNode } from 'react';

export function PageIntro({ title, description, children }: { title: string; description?: string; children?: ReactNode }) {
  return (
    <header className="border-b border-line/70">
      <div className="site-container pb-9 pt-12 sm:pb-11 sm:pt-16">
        <h1 className="max-w-3xl text-balance text-[30px] font-semibold leading-[1.1] tracking-[-0.03em] text-ink sm:text-[38px]">{title}</h1>
        {description ? <p className="mt-3.5 max-w-2xl text-pretty text-[15px] leading-relaxed text-muted">{description}</p> : null}
        {children ? <div className="mt-6">{children}</div> : null}
      </div>
    </header>
  );
}
