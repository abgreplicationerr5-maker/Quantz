/** @type {import('tailwindcss').Config} */
const v = (name) => `rgb(var(${name}) / <alpha-value>)`;

module.exports = {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        base: v('--c-bg'),
        panel: v('--c-panel'),
        deep: v('--c-deep'),
        raised: v('--c-raised'),
        line: v('--c-line'),
        'line-soft': v('--c-line-soft'),
        ink: v('--c-ink'),
        muted: v('--c-muted'),
        faint: v('--c-faint'),
        accent: v('--c-accent'),
        'accent-ink': v('--c-accent-ink'),
        danger: v('--c-danger'),
        warn: v('--c-warn'),
        ok: v('--c-ok'),
        info: v('--c-info'),
      },
      fontFamily: {
        sans: ['"Geist Variable"', 'Geist', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"Geist Mono Variable"', '"Geist Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
        code: ['"JetBrains Mono Variable"', '"JetBrains Mono"', 'ui-monospace', 'monospace'],
      },
      maxWidth: {
        shell: '1200px',
        prose: '44rem',
        docs: '46rem',
      },
      borderRadius: {
        DEFAULT: '3px',
        md: '4px',
      },
      transitionTimingFunction: {
        out: 'cubic-bezier(0.2, 0.7, 0.2, 1)',
      },
    },
  },
  plugins: [],
};
