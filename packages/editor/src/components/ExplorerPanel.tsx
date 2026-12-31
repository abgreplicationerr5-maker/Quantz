import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  FileCode,
  FileImage,
  FileJson,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Hash,
  History,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import {
  Button,
  EmptyState,
  IconButton,
  Modal,
  SectionTitle,
  Spinner,
  cn,
  useContextMenu,
  type MenuItem,
} from '@quantz/ui';
import type { Checkpoint, FileEntry } from '@quantz/shared';
import { QZ } from '../lib/context';
import {
  createEntry,
  deleteCheckpoint,
  deleteEntry,
  importFilesInto,
  openDesktopFolder,
  openFileFromTree,
  openLocalFolder,
  refreshDir,
  refreshRoot,
  renameEntry,
  restoreCheckpoint,
} from '../lib/workspace';
import { toast } from '../lib/toast-bridge';
import { useAppStore } from '../state/app-store';

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const CODE_EXT = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'php', 'swift', 'sh', 'bash', 'zsh', 'ps1', 'sql', 'graphql', 'gql', 'toml', 'yaml', 'yml']);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp', 'avif']);

function FileGlyph({ name, open }: { name: string; open?: boolean }): ReactNode {
  const dot = name.lastIndexOf('.');
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
  const base = name.slice(0, dot > 0 ? dot : name.length).toLowerCase();
  if (IMAGE_EXT.has(ext)) return <FileImage className="h-3.5 w-3.5 shrink-0 text-accent/80" />;
  if (ext === 'json') return <FileJson className="h-3.5 w-3.5 shrink-0 text-warn" />;
  if (ext === 'css' || ext === 'scss' || ext === 'less' || ext === 'sass') return <Hash className="h-3.5 w-3.5 shrink-0 text-info" />;
  if (ext === 'html' || ext === 'htm' || ext === 'xml') return <FileCode className="h-3.5 w-3.5 shrink-0 text-warn" />;
  if (CODE_EXT.has(ext)) return <FileCode className="h-3.5 w-3.5 shrink-0 text-info" />;
  if (ext === 'md' || ext === 'mdx' || ext === 'txt' || ext === 'rst' || base === 'readme' || base === 'license') return <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />;
  return <FileText className="h-3.5 w-3.5 shrink-0 text-faint" />;
}

function timeAgo(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  const sec = Math.round(diff / 1000);
  if (sec < 45) return 'just now';
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.round(hr / 24);
  if (day < 30) return `${day}d ago`;
  return new Date(ts).toLocaleDateString();
}

function copyText(text: string): void {
  navigator.clipboard
    .writeText(text)
    .then(() => toast({ title: 'Copied path', description: text, tone: 'info' }))
    .catch(() => toast({ title: 'Clipboard unavailable', tone: 'warn' }));
}

/* ------------------------------------------------------------------ */
/* Inline name input (create / rename)                                 */
/* ------------------------------------------------------------------ */

function NameInput({
  initial,
  placeholder,
  depth,
  type,
  onSubmit,
  onCancel,
}: {
  initial: string;
  placeholder: string;
  depth: number;
  type: 'file' | 'dir';
  onSubmit: (name: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const inputRef = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const cancelled = useRef(false);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.focus();
    if (initial) {
      const dot = initial.lastIndexOf('.');
      el.setSelectionRange(0, dot > 0 ? dot : initial.length);
    }
  }, [initial]);

  const submit = async () => {
    if (submitting.current || cancelled.current) return;
    const name = value.trim();
    if (!name) {
      cancelled.current = true;
      onCancel();
      return;
    }
    submitting.current = true;
    try {
      const ok = await onSubmit(name);
      if (!ok) submitting.current = false;
    } catch {
      submitting.current = false;
    }
  };

  return (
    <div className="qz-row flex h-[26px] items-center gap-1.5" style={{ paddingLeft: 8 + depth * 12 + 14 }}>
      {type === 'dir' ? <Folder className="h-3.5 w-3.5 shrink-0 text-muted" /> : <FileText className="h-3.5 w-3.5 shrink-0 text-muted" />}
      <input
        ref={inputRef}
        value={value}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        aria-label={placeholder}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            void submit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            cancelled.current = true;
            onCancel();
          }
        }}
        onBlur={() => {
          if (!submitting.current && !cancelled.current) onCancel();
        }}
        className="h-[21px] min-w-0 flex-1 rounded border border-accent/60 bg-bg px-1.5 text-[12.5px] text-ink outline-none placeholder:text-faint"
      />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Panel                                                               */
/* ------------------------------------------------------------------ */

interface CreatingState {
  dir: string;
  type: 'file' | 'dir';
}

interface RenamingState {
  path: string;
  type: 'file' | 'dir';
  name: string;
}

interface DeletingState {
  path: string;
  type: 'file' | 'dir';
}

export function ExplorerPanel() {
  const entries = useAppStore((s) => s.entries);
  const expandedDirs = useAppStore((s) => s.expandedDirs);
  const treeLoading = useAppStore((s) => s.treeLoading);
  const selectedPath = useAppStore((s) => s.selectedPath);
  const tabs = useAppStore((s) => s.tabs);
  const activeTab = useAppStore((s) => s.activeTab);
  const files = useAppStore((s) => s.files);
  const checkpoints = useAppStore((s) => s.checkpoints);
  const workspaceKind = useAppStore((s) => s.workspaceKind);
  const workspaceName = useAppStore((s) => s.workspaceName);
  const hasFs = QZ.fs != null && workspaceKind !== 'none';

  const [creating, setCreating] = useState<CreatingState | null>(null);
  const [renaming, setRenaming] = useState<RenamingState | null>(null);
  const [deleting, setDeleting] = useState<DeletingState | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [checkpointBusy, setCheckpointBusy] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [rootDragOver, setRootDragOver] = useState(false);
  const { openContextMenu, contextMenuElement } = useContextMenu();

  // Reset transient UI when the workspace changes.
  useEffect(() => {
    setCreating(null);
    setRenaming(null);
    setDeleting(null);
    setDropTarget(null);
  }, [workspaceName]);

  // Make sure the root listing exists when the panel mounts with an attached fs.
  useEffect(() => {
    if (!hasFs) return;
    const st = useAppStore.getState();
    if (st.entries[''] === undefined && !st.treeLoading['']) void refreshRoot();
  }, [hasFs, workspaceKind]);

  /* ---------------- folder actions ---------------- */

  const handleOpenFolder = async () => {
    if (QZ.platform === 'desktop' && QZ.desktop) {
      const path = await QZ.desktop.pickFolder();
      if (path) await openDesktopFolder(path);
      return;
    }
    await openLocalFolder();
  };

  const handleRefresh = () => {
    void refreshRoot();
    for (const dir of Object.keys(expandedDirs)) {
      if (dir && expandedDirs[dir]) void refreshDir(dir);
    }
  };

  const handleCollapseAll = () => {
    const st = useAppStore.getState();
    for (const dir of Object.keys(st.expandedDirs)) {
      if (dir && st.expandedDirs[dir]) st.setExpanded(dir, false);
    }
  };

  /* ---------------- create ---------------- */

  const startCreate = async (dir: string, type: 'file' | 'dir') => {
    if (!hasFs) return;
    setRenaming(null);
    if (dir) {
      useAppStore.getState().setExpanded(dir, true);
      if (!useAppStore.getState().entries[dir]) await refreshDir(dir);
    }
    setCreating({ dir, type });
  };

  const submitCreate = async (name: string): Promise<boolean> => {
    if (!creating) return false;
    const created = await createEntry(creating.dir, name, creating.type);
    if (created) {
      setCreating(null);
      if (creating.type === 'dir') useAppStore.getState().setExpanded(created, true);
      return true;
    }
    return false;
  };

  /* ---------------- rename ---------------- */

  const startRename = (entry: { path: string; name: string; type: 'file' | 'dir' }) => {
    setCreating(null);
    setRenaming({ path: entry.path, name: entry.name, type: entry.type });
  };

  const submitRename = async (name: string): Promise<boolean> => {
    if (!renaming) return false;
    const ok = await renameEntry(renaming.path, name);
    if (ok) {
      setRenaming(null);
      return true;
    }
    return false;
  };

  /* ---------------- delete ---------------- */

  const confirmDelete = async () => {
    if (!deleting) return;
    setDeleteBusy(true);
    try {
      const ok = await deleteEntry(deleting.path);
      if (ok) setDeleting(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  /* ---------------- tree ---------------- */

  const toggleDir = async (entry: FileEntry) => {
    const st = useAppStore.getState();
    if (st.expandedDirs[entry.path]) {
      st.setExpanded(entry.path, false);
      return;
    }
    st.setExpanded(entry.path, true);
    if (!st.entries[entry.path]) {
      await refreshDir(entry.path);
    }
  };

  const openEntry = (entry: FileEntry) => {
    if (entry.type === 'dir') {
      void toggleDir(entry);
    } else {
      void openFileFromTree(entry.path, { preview: true });
    }
  };

  const handleDrop = async (dir: string, e: DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const dropped = Array.from(e.dataTransfer.files ?? []);
    setDropTarget(null);
    setRootDragOver(false);
    if (!hasFs || dropped.length === 0) return;
    if (dir) {
      useAppStore.getState().setExpanded(dir, true);
      if (!useAppStore.getState().entries[dir]) await refreshDir(dir);
    }
    await importFilesInto(dir, dropped);
    toast({
      title: dropped.length === 1 ? `Imported ${dropped[0].name}` : `Imported ${dropped.length} files`,
      description: dir ? `Into ${dir}` : 'Into the workspace root',
      tone: 'success',
    });
  };

  const entryMenuItems = (entry: FileEntry): MenuItem[] => {
    if (entry.type === 'dir') {
      return [
        { id: 'new-file', label: 'New File', icon: <FilePlus className="h-3.5 w-3.5" />, onSelect: () => void startCreate(entry.path, 'file') },
        { id: 'new-folder', label: 'New Folder', icon: <FolderPlus className="h-3.5 w-3.5" />, onSelect: () => void startCreate(entry.path, 'dir') },
        { id: 'sep-1', separator: true },
        { id: 'rename', label: 'Rename…', icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => startRename({ path: entry.path, name: entry.name, type: 'dir' }) },
        { id: 'delete', label: 'Delete', icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onSelect: () => setDeleting({ path: entry.path, type: 'dir' }) },
        { id: 'sep-2', separator: true },
        { id: 'copy', label: 'Copy Path', icon: <Copy className="h-3.5 w-3.5" />, onSelect: () => copyText(entry.path) },
      ];
    }
    return [
      { id: 'open', label: 'Open', icon: <FileText className="h-3.5 w-3.5" />, onSelect: () => void openFileFromTree(entry.path, { pinned: true }) },
      { id: 'sep-1', separator: true },
      { id: 'rename', label: 'Rename…', icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => startRename({ path: entry.path, name: entry.name, type: 'file' }) },
      { id: 'delete', label: 'Delete', icon: <Trash2 className="h-3.5 w-3.5" />, danger: true, onSelect: () => setDeleting({ path: entry.path, type: 'file' }) },
      { id: 'sep-2', separator: true },
      { id: 'copy', label: 'Copy Path', icon: <Copy className="h-3.5 w-3.5" />, onSelect: () => copyText(entry.path) },
    ];
  };

  const rootMenuItems = (): MenuItem[] => [
    { id: 'new-file', label: 'New File', icon: <FilePlus className="h-3.5 w-3.5" />, onSelect: () => void startCreate('', 'file') },
    { id: 'new-folder', label: 'New Folder', icon: <FolderPlus className="h-3.5 w-3.5" />, onSelect: () => void startCreate('', 'dir') },
    { id: 'refresh', label: 'Refresh Explorer', icon: <RefreshCw className="h-3.5 w-3.5" />, onSelect: handleRefresh },
    { id: 'collapse', label: 'Collapse Folders', icon: <ChevronRight className="h-3.5 w-3.5" />, onSelect: handleCollapseAll },
    { id: 'sep-1', separator: true },
    { id: 'open-folder', label: 'Open Folder…', icon: <FolderOpen className="h-3.5 w-3.5" />, onSelect: () => void handleOpenFolder() },
    { id: 'connect', label: 'Connect Environment…', onSelect: () => useAppStore.getState().setConnectDialogOpen(true) },
  ];

  const dirRowClass = (path: string, selected: boolean) =>
    cn(
      'qz-row group flex h-[26px] w-full cursor-pointer items-center gap-1 pr-2 text-left text-[12.5px] transition-colors duration-fast',
      selected ? 'bg-active text-ink' : 'text-ink/90 hover:bg-hover',
      dropTarget === path && 'bg-accent/10 ring-1 ring-inset ring-accent/40',
    );

  const renderDirChildren = (dir: string, depth: number): ReactNode => {
    const loading = treeLoading[dir];
    const list = entries[dir];
    const nodes: ReactNode[] = [];
    if (creating && creating.dir === dir) {
      nodes.push(
        <NameInput
          key={`create:${dir}:${creating.type}`}
          initial=""
          placeholder={creating.type === 'dir' ? 'Folder name' : 'File name'}
          depth={depth}
          type={creating.type}
          onSubmit={submitCreate}
          onCancel={() => setCreating(null)}
        />,
      );
    }
    if (loading && !list) {
      nodes.push(
        <div key={`loading:${dir}`} className="flex h-[24px] items-center gap-1.5 text-xs text-faint" style={{ paddingLeft: 8 + depth * 12 + 14 }}>
          <Spinner className="h-3 w-3" /> Loading…
        </div>,
      );
    }
    if (list) {
      if (list.length === 0 && !creating) {
        nodes.push(
          <div key={`empty:${dir}`} className="py-1 text-xs text-faint" style={{ paddingLeft: 8 + depth * 12 + 14 }}>
            Empty folder
          </div>,
        );
      }
      for (const entry of list) {
        const isDir = entry.type === 'dir';
        const expanded = isDir && Boolean(expandedDirs[entry.path]);
        const selected = selectedPath === entry.path || activeTab === entry.path;
        if (renaming && renaming.path === entry.path) {
          nodes.push(
            <NameInput
              key={`rename:${entry.path}`}
              initial={renaming.name}
              placeholder="New name"
              depth={depth}
              type={renaming.type}
              onSubmit={submitRename}
              onCancel={() => setRenaming(null)}
            />,
          );
          continue;
        }
        nodes.push(
          <div key={entry.path} data-tree-row="true">
            <div
              role="treeitem"
              aria-expanded={isDir ? expanded : undefined}
              aria-selected={selected}
              tabIndex={0}
              title={entry.path}
              data-entry-path={entry.path}
              data-entry-type={entry.type}
              className={dirRowClass(entry.path, selected)}
              style={{ paddingLeft: 8 + depth * 12 }}
              onClick={(e) => {
                if (e.detail > 1) return;
                useAppStore.getState().setSelectedPath(entry.path);
                openEntry(entry);
              }}
              onDoubleClick={(e) => {
                if (!isDir) {
                  e.preventDefault();
                  useAppStore.getState().pinTab(entry.path);
                  void openFileFromTree(entry.path, { pinned: true });
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  useAppStore.getState().setSelectedPath(entry.path);
                  openEntry(entry);
                } else if (e.key === 'F2') {
                  e.preventDefault();
                  startRename({ path: entry.path, name: entry.name, type: entry.type });
                } else if (e.key === 'Delete') {
                  e.preventDefault();
                  setDeleting({ path: entry.path, type: entry.type });
                }
              }}
              onContextMenu={(e) => {
                useAppStore.getState().setSelectedPath(entry.path);
                openContextMenu(e, entryMenuItems(entry));
              }}
              onDragOver={
                isDir
                  ? (e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      if (dropTarget !== entry.path) setDropTarget(entry.path);
                    }
                  : undefined
              }
              onDragLeave={
                isDir
                  ? (e) => {
                      e.stopPropagation();
                      if (dropTarget === entry.path) setDropTarget(null);
                    }
                  : undefined
              }
              onDrop={isDir ? (e) => void handleDrop(entry.path, e) : undefined}
            >
              {isDir ? (
                expanded ? (
                  <ChevronDown className="h-3.5 w-3.5 shrink-0 text-faint" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
                )
              ) : (
                <span className="h-3.5 w-3.5 shrink-0" />
              )}
              {isDir ? (
                expanded ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-accent/80" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-muted" />
                )
              ) : (
                <FileGlyph name={entry.name} />
              )}
              <span className="min-w-0 flex-1 truncate">{entry.name}</span>
            </div>
            {isDir && expanded && renderDirChildren(entry.path, depth + 1)}
          </div>,
        );
      }
    }
    return nodes;
  };

  /* ---------------- checkpoints ---------------- */

  const handleRestore = async (cp: Checkpoint) => {
    setCheckpointBusy(cp.id);
    try {
      await restoreCheckpoint(cp.id);
    } finally {
      setCheckpointBusy(null);
    }
  };

  const handleDeleteCheckpoint = async (cp: Checkpoint) => {
    setCheckpointBusy(cp.id);
    try {
      await deleteCheckpoint(cp.id);
    } finally {
      setCheckpointBusy(null);
    }
  };

  /* ---------------- render ---------------- */

  const deletingTabs = deleting ? tabs.filter((t) => t.path === deleting.path || t.path.startsWith(`${deleting.path}/`)).length : 0;

  return (
    <div className="flex h-full min-h-0 flex-col bg-sidebar text-sm">
      <div className="flex h-[35px] shrink-0 items-center justify-between border-b border-line-soft pl-3 pr-1.5">
        <span className="truncate text-[11px] font-semibold uppercase tracking-[0.07em] text-muted">Explorer</span>
        <div className="flex items-center gap-0.5">
          <IconButton label="New file" size="sm" disabled={!hasFs} onClick={() => void startCreate('', 'file')}>
            <FilePlus className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="New folder" size="sm" disabled={!hasFs} onClick={() => void startCreate('', 'dir')}>
            <FolderPlus className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Refresh explorer" size="sm" disabled={!hasFs} onClick={handleRefresh}>
            <RefreshCw className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Collapse folders" size="sm" disabled={!hasFs} onClick={handleCollapseAll}>
            <ChevronRight className="h-3.5 w-3.5" />
          </IconButton>
          <IconButton label="Open folder" size="sm" onClick={() => void handleOpenFolder()}>
            <FolderOpen className="h-3.5 w-3.5" />
          </IconButton>
        </div>
      </div>

      <div
        className={cn('min-h-0 flex-1 overflow-y-auto pb-2', rootDragOver && 'bg-accent/5 ring-1 ring-inset ring-accent/30')}
        onContextMenu={(e) => {
          if ((e.target as HTMLElement).closest('[data-tree-row]')) return;
          if (!hasFs) return;
          openContextMenu(e, rootMenuItems());
        }}
        onDragOver={(e) => {
          if (!hasFs || !e.dataTransfer?.types?.includes('Files')) return;
          e.preventDefault();
          if (!rootDragOver) setRootDragOver(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
          setRootDragOver(false);
        }}
        onDrop={(e) => void handleDrop('', e)}
      >
        {!hasFs ? (
          <EmptyState
            icon={<FolderOpen className="h-7 w-7" />}
            title="No folder open"
            description="Open a project folder from this computer, or connect a cloud environment to browse and edit its files."
            actions={
              <>
                <Button variant="primary" size="sm" onClick={() => void handleOpenFolder()}>
                  Open folder
                </Button>
                <Button size="sm" onClick={() => useAppStore.getState().setConnectDialogOpen(true)}>
                  Connect environment
                </Button>
              </>
            }
          />
        ) : (
          <>
            {tabs.length > 0 && (
              <section className="mb-1">
                <SectionTitle
                  actions={
                    <IconButton label="Close all editors" size="sm" onClick={() => useAppStore.getState().closeAllTabs()}>
                      <X className="h-3 w-3" />
                    </IconButton>
                  }
                >
                  Open editors
                </SectionTitle>
                {tabs.map((tab) => {
                  const open = files[tab.path];
                  const active = activeTab === tab.path;
                  return (
                    <div
                      key={tab.path}
                      role="button"
                      tabIndex={0}
                      title={tab.path}
                      onClick={() => {
                        useAppStore.getState().setActiveTab(tab.path);
                        if (!open || open.loading || open.error) void openFileFromTree(tab.path);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') useAppStore.getState().setActiveTab(tab.path);
                      }}
                      onContextMenu={(e) => {
                        openContextMenu(e, [
                          {
                            id: 'close',
                            label: 'Close',
                            icon: <X className="h-3.5 w-3.5" />,
                            onSelect: () => useAppStore.getState().closeTab(tab.path),
                          },
                          {
                            id: 'close-others',
                            label: 'Close Others',
                            onSelect: () => useAppStore.getState().closeOtherTabs(tab.path),
                          },
                          {
                            id: 'pin',
                            label: 'Keep Open',
                            icon: <Check className="h-3.5 w-3.5" />,
                            checked: Boolean(tab.pinned),
                            onSelect: () => useAppStore.getState().pinTab(tab.path),
                          },
                          { id: 'sep', separator: true },
                          {
                            id: 'copy',
                            label: 'Copy Path',
                            icon: <Copy className="h-3.5 w-3.5" />,
                            onSelect: () => copyText(tab.path),
                          },
                        ]);
                      }}
                      className={cn(
                        'qz-row group flex h-[26px] w-full cursor-pointer items-center gap-1.5 pl-3 pr-1.5 text-left text-[12.5px] transition-colors duration-fast',
                        active ? 'bg-active text-ink' : 'text-ink/85 hover:bg-hover',
                      )}
                    >
                      <FileGlyph name={tab.path.split('/').pop() ?? tab.path} />
                      <span className="min-w-0 flex-1 truncate">{tab.path.split('/').pop()}</span>
                      {open?.dirty && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-label="Unsaved changes" />}
                      <button
                        type="button"
                        aria-label={`Close ${tab.path}`}
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-faint opacity-0 transition-opacity hover:bg-active hover:text-ink group-hover:opacity-100"
                        onClick={(e) => {
                          e.stopPropagation();
                          useAppStore.getState().closeTab(tab.path);
                        }}
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </div>
                  );
                })}
              </section>
            )}

            <section className="mb-1">
              <SectionTitle
                actions={
                  <span className="flex items-center gap-0.5">
                    <IconButton label="New file" size="sm" onClick={() => void startCreate('', 'file')}>
                      <Plus className="h-3 w-3" />
                    </IconButton>
                    <IconButton label="Refresh root" size="sm" onClick={() => void refreshRoot()}>
                      <RefreshCw className="h-3 w-3" />
                    </IconButton>
                  </span>
                }
              >
                <span className="block max-w-[150px] truncate normal-case tracking-normal text-[11px] font-semibold text-muted" title={workspaceName || 'Workspace'}>
                  {workspaceName || 'Workspace'}
                </span>
              </SectionTitle>
              <div role="tree" aria-label="Workspace files">
                {renderDirChildren('', 0)}
              </div>
            </section>

            <section>
              <SectionTitle
                actions={
                  <span className="text-[10.5px] text-faint">{checkpoints.length > 0 ? checkpoints.length : ''}</span>
                }
              >
                Checkpoints
              </SectionTitle>
              {checkpoints.length === 0 ? (
                <div className="px-3 pb-1 text-[11px] leading-4 text-faint">No checkpoints yet. AI edits create one automatically.</div>
              ) : (
                checkpoints.map((cp) => (
                  <div
                    key={cp.id}
                    className="qz-row group flex min-h-[34px] items-start gap-2 py-1 pl-3 pr-1.5 hover:bg-hover"
                    title={`${cp.files.length} file${cp.files.length === 1 ? '' : 's'}`}
                  >
                    <History className="mt-0.5 h-3.5 w-3.5 shrink-0 text-faint" />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[12px] text-ink">{cp.label}</div>
                      <div className="text-[10.5px] text-faint">
                        {timeAgo(cp.createdAt)} · {cp.files.length} file{cp.files.length === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {checkpointBusy === cp.id ? (
                        <Spinner className="h-3 w-3" />
                      ) : (
                        <>
                          <IconButton label={`Restore "${cp.label}"`} size="sm" onClick={() => void handleRestore(cp)}>
                            <RotateCcw className="h-3 w-3" />
                          </IconButton>
                          <IconButton label={`Delete checkpoint "${cp.label}"`} size="sm" tone="danger" onClick={() => void handleDeleteCheckpoint(cp)}>
                            <Trash2 className="h-3 w-3" />
                          </IconButton>
                        </>
                      )}
                    </div>
                  </div>
                ))
              )}
            </section>
          </>
        )}
      </div>

      {contextMenuElement}

      <Modal
        open={deleting !== null}
        onClose={() => {
          if (!deleteBusy) setDeleting(null);
        }}
        title={deleting?.type === 'dir' ? 'Delete folder?' : 'Delete file?'}
        width="sm"
        footer={
          <>
            <Button size="sm" variant="ghost" disabled={deleteBusy} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button size="sm" variant="danger" loading={deleteBusy} onClick={() => void confirmDelete()}>
              Delete
            </Button>
          </>
        }
      >
        <p className="text-[12.5px] leading-5 text-muted">
          This permanently deletes <span className="font-code text-ink">{deleting?.path}</span>
          {deleting?.type === 'dir' ? ' and everything inside it' : ''}.
          {deletingTabs > 0 ? ` ${deletingTabs} open editor tab${deletingTabs === 1 ? '' : 's'} will close.` : ''} This cannot be undone from the editor.
        </p>
      </Modal>
    </div>
  );
}
