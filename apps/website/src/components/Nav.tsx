import { useEffect, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { QuantzLogo } from './Logo';
import { SITE } from '../lib/site';

const links = [
  { to: '/download', label: 'Download' },
  { to: '/docs', label: 'Documentation' },
  { to: '/changelog', label: 'Changelog' },
];

export function Nav() {
  const [open, setOpen] = useState(false);
  const location = useLocation();

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  return (
    <header className="sticky top-0 z-50 border-b border-line/70 bg-base/95 backdrop-blur-[2px]">
      <div className="site-container flex h-[52px] items-center justify-between gap-6">
        <div className="flex items-center gap-7">
          <QuantzLogo />
          <nav aria-label="Primary" className="hidden items-center gap-0.5 md:flex">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) => `nav-link ${isActive ? 'nav-link-active' : ''}`}
              >
                {link.label}
              </NavLink>
            ))}
            <a href={SITE.githubUrl} target="_blank" rel="noreferrer" className="nav-link inline-flex items-center gap-1">
              GitHub
              <ArrowUpRight className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
            </a>
          </nav>
        </div>

        <div className="hidden items-center gap-2 md:flex">
          <NavLink
            to="/account"
            className={({ isActive }) => `btn-secondary btn-sm ${isActive ? 'border-[#3d4044] text-ink' : ''}`}
          >
            Sign in
          </NavLink>
        </div>

        <button
          type="button"
          className="btn-quiet -mr-2 h-9 w-9 px-0 md:hidden"
          aria-expanded={open}
          aria-controls="mobile-menu"
          aria-label={open ? 'Close menu' : 'Open menu'}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X className="h-[18px] w-[18px]" aria-hidden="true" /> : <Menu className="h-[18px] w-[18px]" aria-hidden="true" />}
        </button>
      </div>

      {open ? (
        <div id="mobile-menu" className="border-t border-line/70 bg-base md:hidden">
          <nav aria-label="Mobile" className="site-container flex flex-col py-3">
            {links.map((link) => (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) => `rounded-[3px] px-1 py-2.5 text-[14px] ${isActive ? 'text-ink' : 'text-muted'}`}
              >
                {link.label}
              </NavLink>
            ))}
            <a href={SITE.githubUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1 px-1 py-2.5 text-[14px] text-muted">
              GitHub <ArrowUpRight className="h-3.5 w-3.5 text-faint" aria-hidden="true" />
            </a>
            <NavLink to="/account" className="btn-secondary btn-sm mt-3 self-start">
              Sign in
            </NavLink>
          </nav>
        </div>
      ) : null}
    </header>
  );
}
