const env = import.meta.env;

const repo = (env.VITE_GITHUB_REPO as string | undefined) || 'abgreplicationerr5-maker/Quantz';

export const SITE = {
  name: 'Quantz',
  version: '0.1.0',
  repo,
  githubUrl: `https://github.com/${repo}`,
  releasesUrl: `https://github.com/${repo}/releases`,
  issuesUrl: `https://github.com/${repo}/issues`,
  rawBase: `https://raw.githubusercontent.com/${repo}/main`,
  ideUrl: (env.VITE_IDE_URL as string | undefined) || 'https://quantz-ide.vercel.app',
  websiteUrl: (env.VITE_WEBSITE_URL as string | undefined) || 'https://quantz-website.vercel.app',
  supabaseUrl: (env.VITE_SUPABASE_URL as string | undefined) || '',
  supabaseAnonKey: (env.VITE_SUPABASE_ANON_KEY as string | undefined) || '',
} as const;

export const RELEASES_API = `https://api.github.com/repos/${SITE.repo}/releases?per_page=30`;

export const LICENSE = 'MIT';
