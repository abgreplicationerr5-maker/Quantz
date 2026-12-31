export interface DocsNavGroup {
  title: string;
  items: Array<{ to: string; label: string; end?: boolean }>;
}

export const docsNav: DocsNavGroup[] = [
  {
    title: 'Getting started',
    items: [
      { to: '/docs', label: 'Overview', end: true },
      { to: '/docs/installation', label: 'Installation' },
    ],
  },
  {
    title: 'AI',
    items: [
      { to: '/docs/providers', label: 'Providers and keys' },
      { to: '/docs/models', label: 'Local models' },
    ],
  },
  {
    title: 'Infrastructure',
    items: [
      { to: '/docs/cloud', label: 'Cloud environments' },
      { to: '/docs/architecture', label: 'Architecture and self-hosting' },
    ],
  },
  {
    title: 'Reference',
    items: [{ to: '/docs/shortcuts', label: 'Keyboard shortcuts' }],
  },
];
