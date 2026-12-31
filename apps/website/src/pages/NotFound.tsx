import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';

export function NotFound() {
  return (
    <section className="border-b border-line/70">
      <div className="site-container py-24 sm:py-32">
        <p className="font-mono text-[12px] text-faint">404</p>
        <h1 className="mt-3 text-[34px] font-semibold tracking-[-0.03em] text-ink sm:text-[42px]">This page does not exist.</h1>
        <p className="mt-3 max-w-md text-[14.5px] leading-relaxed text-muted">
          The address may be misspelled, or the page may have moved. Try the documentation or start from the homepage.
        </p>
        <div className="mt-7 flex flex-wrap gap-2.5">
          <Link to="/" className="btn-primary">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to Quantz
          </Link>
          <Link to="/docs" className="btn-secondary">
            Documentation
          </Link>
        </div>
      </div>
    </section>
  );
}
