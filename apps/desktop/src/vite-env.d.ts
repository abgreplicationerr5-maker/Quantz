/// <reference types="vite/client" />

interface Window {
  /** Present when the page runs inside the Tauri desktop shell. */
  __TAURI_INTERNALS__?: unknown;
}
