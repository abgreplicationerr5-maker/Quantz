import { Blocks, Cloud, Cpu, Database, Files, GitBranch, Play, Rocket, Search, Settings, User } from 'lucide-react';
import { IconButton, cn } from '@quantz/ui';
import { useAppStore, type ActivityId } from '../state/app-store';

interface ActivityItem {
  id: ActivityId;
  label: string;
  icon: React.ReactNode;
}

const TOP_ITEMS: ActivityItem[] = [
  { id: 'explorer', label: 'Explorer (Ctrl+Shift+E)', icon: <Files size={19} strokeWidth={1.6} /> },
  { id: 'search', label: 'Search (Ctrl+Shift+F)', icon: <Search size={19} strokeWidth={1.6} /> },
  { id: 'git', label: 'Source Control (Ctrl+Shift+G)', icon: <GitBranch size={19} strokeWidth={1.6} /> },
  { id: 'run', label: 'Run & Debug (Ctrl+Shift+D)', icon: <Play size={19} strokeWidth={1.6} /> },
  { id: 'extensions', label: 'Extensions (Ctrl+Shift+X)', icon: <Blocks size={19} strokeWidth={1.6} /> },
];

const BOTTOM_ITEMS: ActivityItem[] = [
  { id: 'cloud', label: 'Cloud & Environments', icon: <Cloud size={19} strokeWidth={1.6} /> },
  { id: 'models', label: 'Models & Keys (Ctrl+Shift+M)', icon: <Cpu size={19} strokeWidth={1.6} /> },
  { id: 'database', label: 'Database', icon: <Database size={19} strokeWidth={1.6} /> },
  { id: 'deployments', label: 'Deployments', icon: <Rocket size={19} strokeWidth={1.6} /> },
];

export function ActivityBar({ hidden }: { hidden?: boolean }) {
  const sidebarView = useAppStore((s) => s.sidebarView);
  const sidebarVisible = useAppStore((s) => s.sidebarVisible);
  const setSidebarView = useAppStore((s) => s.setSidebarView);
  const setAuthDialogOpen = useAppStore((s) => s.setAuthDialogOpen);
  const auth = useAppStore((s) => s.auth);
  if (hidden) return null;

  const item = (entry: ActivityItem) => {
    const active = sidebarVisible && sidebarView === entry.id;
    return (
      <button
        key={entry.id}
        type="button"
        aria-label={entry.label}
        aria-pressed={active}
        data-tip={entry.label}
        data-side="right"
        onClick={() => setSidebarView(entry.id)}
        className={cn(
          'qz-tooltip relative flex h-10 w-11 items-center justify-center transition-colors',
          active ? 'text-ink' : 'text-faint hover:text-ink',
        )}
      >
        {active && <span className="absolute left-0 top-1/2 h-5 w-[2px] -translate-y-1/2 rounded-r bg-accent" />}
        {entry.icon}
      </button>
    );
  };

  return (
    <nav aria-label="Primary" className="flex w-11 shrink-0 flex-col items-center justify-between border-r border-line-soft bg-sidebar py-1.5">
      <div className="flex flex-col items-center">{TOP_ITEMS.map(item)}</div>
      <div className="flex flex-col items-center gap-0.5">
        {BOTTOM_ITEMS.map(item)}
        <span className="my-1 h-px w-6 bg-line" />
        <IconButton
          label={auth.user ? `Account: ${auth.user.email}` : 'Sign in / Account'}
          side="right"
          onClick={() => setAuthDialogOpen(true)}
          className="h-10 w-11 rounded-none"
        >
          {auth.user ? (
            <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent/15 text-[10px] font-semibold text-accent">
              {(auth.user.name || auth.user.email || '?').slice(0, 1).toUpperCase()}
            </span>
          ) : (
            <User size={19} strokeWidth={1.6} />
          )}
        </IconButton>
        {item({ id: 'settings', label: 'Settings (Ctrl+,)', icon: <Settings size={19} strokeWidth={1.6} /> })}
      </div>
    </nav>
  );
}
