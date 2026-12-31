import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type RefObject,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from 'react';
import { createPortal } from 'react-dom';
import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { Check, ChevronDown, Copy, Loader2, X } from 'lucide-react';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/* ------------------------------------------------------------------ */
/* Buttons                                                             */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'subtle';
type ButtonSize = 'xs' | 'sm' | 'md';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-95 active:brightness-90 font-medium',
  secondary: 'bg-elevated text-ink border border-line hover:bg-hover hover:border-faint/50',
  ghost: 'text-muted hover:text-ink hover:bg-hover',
  danger: 'bg-danger/12 text-danger border border-danger/25 hover:bg-danger/18',
  subtle: 'bg-hover text-ink hover:bg-active',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  xs: 'h-6 px-2 text-xs gap-1.5 rounded',
  sm: 'h-7 px-2.5 text-sm gap-1.5 rounded',
  md: 'h-8 px-3 text-sm gap-2 rounded-md',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

export function Button({ variant = 'secondary', size = 'sm', loading, className, children, disabled, ...rest }: ButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex select-none items-center justify-center whitespace-nowrap transition-[background-color,border-color,color,filter,opacity] duration-fast disabled:cursor-not-allowed disabled:opacity-45',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        className,
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string;
  side?: 'bottom' | 'right';
  active?: boolean;
  size?: 'sm' | 'md';
  tone?: 'default' | 'accent' | 'danger';
}

export function IconButton({ label, side = 'bottom', active, size = 'md', tone = 'default', className, children, ...rest }: IconButtonProps) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={active}
      data-tip={label}
      data-side={side}
      className={cn(
        'qz-tooltip inline-flex shrink-0 items-center justify-center rounded transition-colors duration-fast disabled:pointer-events-none disabled:opacity-40',
        size === 'sm' ? 'h-6 w-6' : 'h-7 w-7',
        active ? 'bg-active text-ink' : 'text-muted hover:bg-hover hover:text-ink',
        tone === 'accent' && active && 'text-accent',
        tone === 'danger' && 'hover:text-danger',
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

export const inputClass =
  'h-7 w-full rounded border border-line bg-bg px-2 text-sm text-ink placeholder:text-faint transition-colors duration-fast hover:border-faint/50 focus:border-accent/60 focus:outline-none disabled:opacity-50';

export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(inputClass, className)} {...rest} />;
}

export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        'w-full resize-none rounded border border-line bg-bg px-2 py-1.5 text-sm text-ink placeholder:text-faint transition-colors duration-fast hover:border-faint/50 focus:border-accent/60 focus:outline-none',
        className,
      )}
      {...rest}
    />
  );
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div className={cn('relative inline-flex', className)}>
      <select
        className="h-7 w-full cursor-pointer appearance-none rounded border border-line bg-bg pl-2 pr-6 text-sm text-ink transition-colors duration-fast hover:border-faint/50 focus:border-accent/60 focus:outline-none"
        {...rest}
      >
        {children}
      </select>
      <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
    </div>
  );
}

export function Field({ label, hint, children, className }: { label: string; hint?: string; children: ReactNode; className?: string }) {
  return (
    <label className={cn('block', className)}>
      <span className="mb-1 block text-xs font-medium text-muted">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-2xs leading-4 text-faint">{hint}</span>}
    </label>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative inline-flex h-[16px] w-[28px] shrink-0 items-center rounded-full border transition-colors duration-fast disabled:opacity-40',
        checked ? 'border-accent/60 bg-accent/85' : 'border-line bg-active',
      )}
    >
      <span
        className={cn(
          'absolute top-1/2 h-[10px] w-[10px] -translate-y-1/2 rounded-full transition-transform duration-fast',
          checked ? 'left-[4px] translate-x-[11px] bg-accent-ink' : 'left-[3px] bg-muted',
        )}
      />
    </button>
  );
}

/* ------------------------------------------------------------------ */
/* Small display pieces                                                */
/* ------------------------------------------------------------------ */

export function Badge({
  children,
  tone = 'neutral',
  className,
}: {
  children: ReactNode;
  tone?: 'neutral' | 'accent' | 'outline' | 'danger' | 'warn' | 'info';
  className?: string;
}) {
  const tones: Record<string, string> = {
    neutral: 'bg-active/70 text-muted border-transparent',
    accent: 'bg-accent/12 text-accent border-accent/25',
    outline: 'bg-transparent text-muted border-line',
    danger: 'bg-danger/12 text-danger border-danger/25',
    warn: 'bg-warn/12 text-warn border-warn/25',
    info: 'bg-info/12 text-info border-info/25',
  };
  return (
    <span className={cn('inline-flex h-[18px] items-center gap-1 rounded border px-1.5 text-2xs font-medium leading-none', tones[tone], className)}>
      {children}
    </span>
  );
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex h-[18px] min-w-[18px] items-center justify-center rounded border border-line bg-elevated px-1 font-mono text-[10px] leading-none text-muted',
        className,
      )}
    >
      {children}
    </kbd>
  );
}

export function Spinner({ className }: { className?: string }) {
  return <Loader2 className={cn('h-3.5 w-3.5 animate-spin text-muted', className)} />;
}

export function SectionTitle({ children, actions, className }: { children: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn('flex h-7 items-center justify-between px-3', className)}>
      <span className="text-[11px] font-semibold uppercase tracking-[0.07em] text-faint">{children}</span>
      {actions && <div className="flex items-center gap-0.5">{actions}</div>}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  actions,
  className,
  compact,
}: {
  icon?: ReactNode;
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div className={cn('flex flex-col items-center justify-center text-center', compact ? 'gap-2 px-4 py-6' : 'gap-2.5 px-6 py-10', className)}>
      {icon && <div className="mb-0.5 text-faint">{icon}</div>}
      <div className="text-sm font-medium text-ink">{title}</div>
      {description && <div className="max-w-[320px] text-xs leading-[18px] text-muted">{description}</div>}
      {actions && <div className="mt-2 flex flex-wrap items-center justify-center gap-2">{actions}</div>}
    </div>
  );
}

export function Divider({ className }: { className?: string }) {
  return <div className={cn('h-px bg-line-soft', className)} />;
}

export function StatusDot({ tone = 'neutral', pulse, className }: { tone?: 'ok' | 'warn' | 'error' | 'neutral' | 'accent'; pulse?: boolean; className?: string }) {
  const colors: Record<string, string> = {
    ok: 'bg-added',
    warn: 'bg-warn',
    error: 'bg-danger',
    neutral: 'bg-faint',
    accent: 'bg-accent',
  };
  return <span className={cn('inline-block h-[7px] w-[7px] shrink-0 rounded-full', colors[tone], pulse && 'animate-pulse-dot', className)} />;
}

/* ------------------------------------------------------------------ */
/* Modal                                                               */
/* ------------------------------------------------------------------ */

export function Modal({
  open,
  onClose,
  title,
  description,
  children,
  footer,
  width = 'md',
  className,
}: {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = panelRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        );
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    const prev = document.activeElement as HTMLElement | null;
    const t = window.setTimeout(() => {
      const auto = panelRef.current?.querySelector<HTMLElement>('[data-autofocus]');
      (auto ?? panelRef.current?.querySelector<HTMLElement>('input, textarea, select, button'))?.focus();
    }, 20);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      window.clearTimeout(t);
      prev?.focus?.();
    };
  }, [open, onClose]);

  if (!open) return null;
  const widths = { sm: 'max-w-[380px]', md: 'max-w-[500px]', lg: 'max-w-[680px]', xl: 'max-w-[900px]' };
  return createPortal(
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center overflow-y-auto bg-black/55 p-4 pt-[10vh] backdrop-blur-[1.5px] animate-fade-in"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={cn('w-full rounded-lg border border-line bg-elevated shadow-panel outline-none animate-scale-in', widths[width], className)}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line-soft px-4 py-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-[14px] font-semibold tracking-[-0.01em] text-ink">
              {title}
            </h2>
            {description && <p className="mt-0.5 text-xs leading-[17px] text-muted">{description}</p>}
          </div>
          <IconButton label="Close" size="sm" onClick={onClose} className="-mr-1 -mt-0.5">
            <X className="h-3.5 w-3.5" />
          </IconButton>
        </div>
        <div className="px-4 py-3.5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line-soft px-4 py-2.5">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* Popover                                                             */
/* ------------------------------------------------------------------ */

export function Popover({
  open,
  onClose,
  anchorRef,
  children,
  className,
  width,
  align = 'start',
  side = 'bottom',
  offset = 4,
}: {
  open: boolean;
  onClose: () => void;
  anchorRef: RefObject<HTMLElement | null>;
  children: ReactNode;
  className?: string;
  width?: number;
  align?: 'start' | 'end';
  side?: 'bottom' | 'top';
  offset?: number;
}) {
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const update = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const r = anchor.getBoundingClientRect();
    const panel = panelRef.current;
    const pw = panel?.offsetWidth ?? width ?? 240;
    const ph = panel?.offsetHeight ?? 240;
    let left = align === 'end' ? r.right - pw : r.left;
    left = Math.max(8, Math.min(left, window.innerWidth - pw - 8));
    let top = side === 'bottom' ? r.bottom + offset : r.top - ph - offset;
    if (side === 'bottom' && top + ph > window.innerHeight - 8) top = r.top - ph - offset;
    if (side === 'top' && top < 8) top = r.bottom + offset;
    top = Math.max(8, Math.min(top, window.innerHeight - ph - 8));
    setPos({ left, top });
  }, [anchorRef, align, side, offset, width]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    update();
    const raf = requestAnimationFrame(update);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (panelRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
        anchorRef.current?.focus?.();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
    };
  }, [open, update, onClose, anchorRef]);

  if (!open) return null;
  return createPortal(
    <div
      ref={panelRef}
      style={{ position: 'fixed', left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}
      className={cn('z-[60] animate-scale-in', className)}
      onMouseDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>,
    document.body,
  );
}

export const menuPanelClass =
  'rounded-md border border-line bg-elevated p-1 shadow-menu text-ink';

export interface MenuItem {
  id: string;
  label?: string;
  /** Secondary line under the label. The label and description wrap instead of truncating. */
  description?: string;
  icon?: ReactNode;
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  heading?: string;
  onSelect?: () => void;
}

/* ------------------------------------------------------------------ */
/* Menu list (keyboard navigable)                                      */
/* ------------------------------------------------------------------ */

export function MenuList({
  items,
  onClose,
  autoFocus = true,
  activeIndex,
  setActiveIndex,
  className,
}: {
  items: MenuItem[];
  onClose: () => void;
  autoFocus?: boolean;
  activeIndex?: number;
  setActiveIndex?: (i: number) => void;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [internal, setInternal] = useState(-1);
  const active = activeIndex ?? internal;
  const setActive = setActiveIndex ?? setInternal;

  const selectable = useMemo(
    () => items.map((it, i) => ({ it, i })).filter(({ it }) => !it.separator && !it.disabled && !it.heading && it.onSelect),
    [items],
  );

  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  const move = (delta: number) => {
    if (selectable.length === 0) return;
    const pos = selectable.findIndex(({ i }) => i === active);
    const next = selectable[(pos + delta + selectable.length) % selectable.length];
    setActive(next.i);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (selectable[0]) setActive(selectable[0].i);
    } else if (e.key === 'End') {
      e.preventDefault();
      if (selectable.length) setActive(selectable[selectable.length - 1].i);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      const item = items[active];
      if (item && !item.disabled && item.onSelect) {
        item.onSelect();
        onClose();
      }
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <div ref={ref} role="menu" tabIndex={-1} onKeyDown={onKeyDown} className={cn(menuPanelClass, 'outline-none', className)}>
      {items.map((item, i) => {
        if (item.separator) return <div key={item.id} className="my-1 h-px bg-line-soft" role="separator" />;
        if (item.heading) {
          return (
            <div key={item.id} className="px-2 pb-1 pt-1.5 text-[10.5px] font-semibold uppercase tracking-[0.07em] text-faint">
              {item.heading}
            </div>
          );
        }
        return (
          <button
            key={item.id}
            type="button"
            role="menuitem"
            disabled={item.disabled}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (item.disabled) return;
              item.onSelect?.();
              onClose();
            }}
            className={cn(
              'flex w-full items-start gap-2 rounded px-2 text-left text-sm transition-colors duration-fast disabled:opacity-40',
              item.description ? 'py-1.5' : 'h-[26px] items-center',
              i === active ? 'bg-hover text-ink' : 'text-ink/90',
              item.danger && 'text-danger',
            )}
          >
            {item.icon && (
              <span className={cn('flex h-3.5 w-3.5 shrink-0 items-center justify-center text-muted', item.description && 'mt-[3px]', item.danger && 'text-danger')}>
                {item.icon}
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className={cn('block', item.description ? 'whitespace-normal break-words text-[12.5px] leading-[17px]' : 'truncate')}>{item.label}</span>
              {item.description && (
                <span className="mt-0.5 block whitespace-normal break-words text-[11px] leading-[15px] text-faint">{item.description}</span>
              )}
            </span>
            {item.checked && <Check className={cn('h-3.5 w-3.5 shrink-0 text-accent', item.description && 'mt-[3px]')} />}
            {item.shortcut && <span className="shrink-0 font-mono text-[10.5px] text-faint">{item.shortcut}</span>}
          </button>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Context menu                                                        */
/* ------------------------------------------------------------------ */

export interface ContextMenuState {
  x: number;
  y: number;
  items: MenuItem[];
}

export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const openContextMenu = useCallback((event: { preventDefault: () => void; clientX: number; clientY: number; stopPropagation?: () => void }, items: MenuItem[]) => {
    event.preventDefault();
    event.stopPropagation?.();
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, []);
  const close = useCallback(() => setMenu(null), []);

  const element = menu ? <ContextMenuHost menu={menu} onClose={close} /> : null;
  return { openContextMenu, closeContextMenu: close, contextMenuElement: element };
}

export function ContextMenuHost({ menu, onClose }: { menu: ContextMenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: menu.x, top: menu.y });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({
      left: Math.max(6, Math.min(menu.x, window.innerWidth - r.width - 6)),
      top: Math.max(6, Math.min(menu.y, window.innerHeight - r.height - 6)),
    });
  }, [menu.x, menu.y]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('blur', onClose);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  return createPortal(
    <div
      ref={ref}
      style={{ position: 'fixed', left: pos.left, top: pos.top, minWidth: 190 }}
      className="z-[90] animate-scale-in"
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList items={menu.items} onClose={onClose} className="max-h-[70vh] overflow-y-auto" />
    </div>,
    document.body,
  );
}

/* ------------------------------------------------------------------ */
/* Toasts                                                              */
/* ------------------------------------------------------------------ */

export interface ToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: 'info' | 'success' | 'error' | 'warn';
  action?: { label: string; onClick: () => void };
}

interface ToastContextValue {
  push: (toast: Omit<ToastItem, 'id'>) => string;
  dismiss: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const timers = useRef(new Map<string, number>());

  const dismiss = useCallback((id: string) => {
    setToasts((list) => list.filter((t) => t.id !== id));
    const timer = timers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      timers.current.delete(id);
    }
  }, []);

  const push = useCallback(
    (toast: Omit<ToastItem, 'id'>) => {
      const id = `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      setToasts((list) => [...list.slice(-3), { ...toast, id }]);
      const timer = window.setTimeout(() => dismiss(id), toast.tone === 'error' ? 8000 : 4500);
      timers.current.set(id, timer);
      return id;
    },
    [dismiss],
  );

  const value = useMemo(() => ({ push, dismiss }), [push, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div className="pointer-events-none fixed bottom-9 right-3 z-[100] flex w-[340px] flex-col gap-2">
          {toasts.map((t) => (
            <div
              key={t.id}
              className="pointer-events-auto flex items-start gap-2.5 rounded-md border border-line bg-elevated px-3 py-2.5 shadow-menu animate-slide-up"
            >
              <StatusDot
                className="mt-1.5"
                tone={t.tone === 'success' ? 'ok' : t.tone === 'error' ? 'error' : t.tone === 'warn' ? 'warn' : 'accent'}
              />
              <div className="min-w-0 flex-1">
                <div className="text-sm font-medium text-ink">{t.title}</div>
                {t.description && <div className="mt-0.5 whitespace-pre-line break-words text-xs leading-[17px] text-muted">{t.description}</div>}
                {t.action && (
                  <button
                    type="button"
                    className="mt-1.5 text-xs font-medium text-accent hover:underline"
                    onClick={() => {
                      t.action?.onClick();
                      dismiss(t.id);
                    }}
                  >
                    {t.action.label}
                  </button>
                )}
              </div>
              <button type="button" onClick={() => dismiss(t.id)} className="mt-0.5 text-faint hover:text-ink" aria-label="Dismiss">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used inside ToastProvider');
  return ctx;
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <IconButton
      label={copied ? 'Copied' : label}
      size="sm"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        } catch {
          // Clipboard unavailable (e.g. insecure context)
        }
      }}
    >
      {copied ? <Check className="h-3 w-3 text-accent" /> : <Copy className="h-3 w-3" />}
    </IconButton>
  );
}
