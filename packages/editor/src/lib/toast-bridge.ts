import type { ToastItem } from '@quantz/ui';

type Handler = (toast: Omit<ToastItem, 'id'>) => void;

let handler: Handler | null = null;

export function bindToast(fn: Handler | null): void {
  handler = fn;
}

/** Push a toast from non-React code (services, runtime). Falls back to console when the UI is not mounted. */
export function toast(input: Omit<ToastItem, 'id'>): void {
  if (handler) handler(input);
  else if (typeof console !== 'undefined') console.info(`[${input.tone ?? 'info'}] ${input.title}${input.description ? ` — ${input.description}` : ''}`);
}
