/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_QUANTZ_PROXY_URL?: string;
  readonly VITE_QUANTZ_API_URL?: string;
  readonly VITE_SUPABASE_URL?: string;
  readonly VITE_SUPABASE_ANON_KEY?: string;
  readonly VITE_IDE_URL?: string;
  readonly VITE_WEBSITE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
