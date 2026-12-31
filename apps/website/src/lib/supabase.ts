import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { SITE } from './site';

let cached: SupabaseClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(SITE.supabaseUrl && SITE.supabaseAnonKey);
}

export function getSupabase(): SupabaseClient | null {
  if (!isSupabaseConfigured()) return null;
  if (!cached) {
    cached = createClient(SITE.supabaseUrl, SITE.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        storageKey: 'quantz.website.auth',
        flowType: 'pkce',
      },
    });
  }
  return cached;
}
