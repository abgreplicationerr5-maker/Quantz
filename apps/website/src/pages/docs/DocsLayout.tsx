import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { docsNav } from '../../docs/nav';

function DocsNav({ onNavigate }: { onNavigate?: () => void }) {
  return (
    <nav aria-label="Documentation" className="space-y-7">
      {docsNav.map((group) => (
        <div key={group.title}>
          <h2 className="text-[12px] font-medium text-ink">{group.title}</h2>
          <ul className="mt-2.5 space-y-0.5 border-l border-line/70">
            {group.items.map((item) => (
              <li key={item.to}>
                <NavLink
                  to={item.to}
                  end={item.end}
                  onClick={onNavigate}
                  className={({ isActive }) =>
                    `-ml-px block border-l py-1.5 pl-3.5 text-[13px] transition-colors ${
                      isActive ? 'border-accent text-ink' : 'border-transparent text-muted hover:text-ink'
                    }`
                  }
                >
                  {item.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

export function DocsLayout() {
  const location = useLocation();
  const current = docsNav.flatMap((g) => g.items).find((i) => (i.end ? location.pathname === i.to : location.pathname === i.to));

  return (
    <div className="border-b border-line/70">
      <div className="site-container py-8 sm:py-11">
        <div className="grid gap-9 lg:grid-cols-[210px_minmax(0,1fr)] lg:gap-14">
          <aside className="hidden lg:block">
            <div className="sticky top-[76px]">
              <DocsNav />
              <div className="mt-8 border-t border-line/70 pt-4">
                <p className="font-mono text-[11px] text-faint">Quantz 0.1.0</p>
              </div>
            </div>
          </aside>

          <div className="min-w-0">
            <details className="mb-7 rounded-md border border-line bg-panel lg:hidden">
              <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-[13px] text-ink">
                <span>
                  Documentation <span className="text-faint">/</span> {current?.label || 'Overview'}
                </span>
                <ChevronDown className="h-4 w-4 text-faint" aria-hidden="true" />
              </summary>
              <div className="border-t border-line/70 px-4 py-4">
                <DocsNav />
              </div>
            </details>
            <Outlet />
          </div>
        </div>
      </div>
    </div>
  );
}
