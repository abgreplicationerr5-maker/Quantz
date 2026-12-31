import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { DocHeader } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';

const entries: Array<{ to: string; title: string; body: string }> = [
  { to: '/docs/installation', title: 'Installation', body: 'Desktop installers, the browser editor, the worker binary and a source build.' },
  { to: '/docs/providers', title: 'Providers and keys', body: 'Nineteen hosted providers, free community inference and custom endpoints.' },
  { to: '/docs/models', title: 'Local models', body: 'Search Hugging Face, run GGUF weights with llama.cpp and choose where they live.' },
  { to: '/docs/cloud', title: 'Cloud environments', body: 'Pair a worker, work on remote machines and keep tasks running after you close the window.' },
  { to: '/docs/architecture', title: 'Architecture', body: 'How the editor, API, relay, worker and Supabase pieces fit together, and how to self-host them.' },
  { to: '/docs/shortcuts', title: 'Keyboard shortcuts', body: 'Defaults for the editor, the agent panel, the terminal and debugging.' },
];

export function DocsHome() {
  return (
    <article>
      <DocHeader
        title="Quantz documentation"
        description="Quantz is a desktop and browser code editor that runs your project on infrastructure you choose and uses the AI provider or local model you pick. Nothing is bundled with a required subscription."
      />

      <div className="prose-q">
        <h2>Two separate decisions</h2>
        <p>
          Quantz keeps the place your code runs separate from the place inference runs. The AI composer has two
          categories, and both are always available:
        </p>
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th>Mode</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Cloud</td>
              <td><code>API Key Mode</code></td>
              <td>Calls a hosted provider with your own key, or any OpenAI-compatible endpoint.</td>
            </tr>
            <tr>
              <td>Cloud</td>
              <td><code>Cloud Environment</code></td>
              <td>Runs the agent and its tools inside a connected cloud workspace.</td>
            </tr>
            <tr>
              <td>Cloud</td>
              <td><code>Free API</code></td>
              <td>Uses AI Horde, public Gradio Spaces or a custom anonymous endpoint without a personal key.</td>
            </tr>
            <tr>
              <td>Local</td>
              <td><code>Local AI Model</code></td>
              <td>Runs GGUF weights that you downloaded to a worker, through llama.cpp.</td>
            </tr>
          </tbody>
        </table>
        <p>
          A project can run on a paired Linux worker while inference runs on Anthropic. Or the project can be a local
          folder in your browser while a local model runs on a GPU machine you paired.
        </p>

        <h2>Repository layout</h2>
        <p>The codebase is a single monorepo. Every part of the stack is in it, including the self-hosted API and worker.</p>
      </div>

      <CodeBlock
        className="mt-4"
        filename="quantz/"
        code={`apps/
  website/      public website (Vite, React, Tailwind)
  web/          browser IDE (hosted, stateless)
  desktop/      Tauri 2 shell + shared editor frontend
  api/          self-hosted API, WebSocket relay, stateless Vercel proxy
  worker/       Quantz worker (Go): files, PTYs, Git, models, database
packages/
  editor/       shared editor application (Monaco, chat, panels)
  ui/           design system and icons
  agent/        agent loop, tools, codebase index
  providers/    provider adapters and model discovery
  ai/           credential vault, free inference clients, usage
  inference/    Hugging Face catalog, GGUF planning
  terminal/     xterm.js integration
  environments/ worker and Vercel Sandbox clients
  git/          GitHub API client
  database/     SQL helpers
  extensions/   Open VSX and themes
  shared/       types, protocol, utilities
supabase/       migrations and row-level security policies
infrastructure/ Docker Compose and container files
docs/           operator and contributor guides
scripts/        installers, release helpers, icon generation`}
      />

      <div className="prose-q mt-8">
        <h2>Start here</h2>
      </div>
      <div className="mt-3 grid border-t border-line sm:grid-cols-2">
        {entries.map((entry) => (
          <Link
            key={entry.to}
            to={entry.to}
            className="group border-b border-line/70 py-4 pr-6 transition-colors hover:bg-raised/30 sm:odd:border-r sm:odd:pr-6 sm:even:pl-6"
          >
            <span className="flex items-center justify-between gap-3">
              <span className="text-[13.5px] font-medium text-ink">{entry.title}</span>
              <ArrowRight className="h-3.5 w-3.5 text-faint transition-colors group-hover:text-accent" aria-hidden="true" />
            </span>
            <span className="mt-1 block text-[12.5px] leading-relaxed text-muted">{entry.body}</span>
          </Link>
        ))}
      </div>
    </article>
  );
}
