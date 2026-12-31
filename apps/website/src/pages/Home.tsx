import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, ArrowDownToLine } from 'lucide-react';
import { HeroEnter, Reveal } from '../components/Motion';
import { Screenshot } from '../components/Screenshot';
import { detectOS, osLabel } from '../lib/platform';
import { SITE } from '../lib/site';

const modes: Array<{ group: string; items: Array<{ name: string; detail: string }> }> = [
  {
    group: 'Cloud',
    items: [
      {
        name: 'API Key Mode',
        detail: 'Your own keys for OpenAI, Anthropic, Google Gemini, OpenRouter, DeepSeek, Groq, Mistral, xAI, Together, Fireworks, Cerebras, Cohere, Hugging Face, Azure OpenAI, Amazon Bedrock, Cloudflare Workers AI, Ollama, llama.cpp or any OpenAI-compatible endpoint.',
      },
      {
        name: 'Cloud Environment',
        detail: 'The agent and its tools run inside a connected cloud workspace, so builds, tests and searches execute next to your code.',
      },
      {
        name: 'Free API',
        detail: 'AI Horde, public Hugging Face Gradio Spaces and custom anonymous endpoints. No personal key. Queues and community limits apply.',
      },
    ],
  },
  {
    group: 'Local',
    items: [
      {
        name: 'Local AI Model',
        detail: 'Search Hugging Face, download GGUF weights to a worker you choose and run them with llama.cpp. The model you selected is the model that answers.',
      },
    ],
  },
];

const extras: Array<{ title: string; detail: string }> = [
  { title: 'Codebase index', detail: 'Incremental file, symbol and full-text index with .gitignore and .quantzignore rules. Secret-like files are skipped before anything reaches a prompt.' },
  { title: 'Tasks & runs', detail: 'Detects package scripts, Python, Go and Cargo projects, then runs build, test and install tasks on a connected worker.' },
  { title: 'Previews', detail: 'Detects listening ports on the worker and opens them in an in-editor preview at desktop, tablet and phone sizes.' },
  { title: 'Databases', detail: 'Connect a Postgres URL and run SQL on the worker, with a result grid and CSV export.' },
  { title: 'Extensions', detail: 'Search Open VSX, install extensions and themes, enable or disable them, and review requested permissions.' },
  { title: 'MCP servers', detail: 'Connect Model Context Protocol servers over Streamable HTTP or legacy SSE. Their tools join the agent with per-server, per-tool and per-mode approval controls.' },
  { title: 'Encrypted vault', detail: 'Provider keys and GitHub or Vercel tokens are sealed with AES-256-GCM under your passphrase. The key never leaves your device.' },
  { title: 'Deployments', detail: 'Connect a Vercel token, browse projects and deployments, inspect logs, redeploy and roll back.' },
  { title: 'Git & GitHub', detail: 'Stage, commit, branch, diff, log, clone, push and pull on the worker. GitHub tokens are kept in the vault.' },
];

export function Home() {
  const [os, setOs] = useState<string>('your platform');
  useEffect(() => {
    setOs(osLabel(detectOS()));
  }, []);

  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden border-b border-line/70">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[420px] grid-lines opacity-[0.35] [mask-image:linear-gradient(to_bottom,black,transparent)]" aria-hidden="true" />
        <div className="site-container relative pb-14 pt-16 sm:pb-16 sm:pt-24">
          <div className="grid items-end gap-10 lg:grid-cols-12 lg:gap-8">
            <HeroEnter className="lg:col-span-7">
              <h1 className="text-[76px] font-semibold leading-[0.86] tracking-[-0.06em] text-ink sm:text-[112px] lg:text-[132px]">
                Quantz
              </h1>
            </HeroEnter>
            <HeroEnter className="lg:col-span-5 lg:pb-2" delay={0.06}>
              <p className="max-w-md text-pretty text-[17px] leading-[1.55] text-muted sm:text-[18px]">
                A code editor for your cloud workspaces, your models and your infrastructure.
              </p>
              <div className="mt-6 flex flex-wrap items-center gap-2.5">
                <Link to="/download" className="btn-primary h-10 px-4 text-[13.5px]">
                  <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
                  Download for {os}
                </Link>
                <a href={SITE.ideUrl} className="btn-secondary h-10 px-4 text-[13.5px]">
                  Open in browser
                  <ArrowUpRight className="h-4 w-4 text-faint" aria-hidden="true" />
                </a>
              </div>
              <p className="mt-4 font-mono text-[11.5px] text-faint">
                No Quantz subscription. Bring your own keys, or use free and local models.
              </p>
            </HeroEnter>
          </div>

          <HeroEnter className="mt-12 sm:mt-16" delay={0.1}>
            <Screenshot
              src="/screenshots/editor.png"
              alt="The Quantz editor: file explorer, TypeScript code with an AI diff, agent panel and terminal."
              caption="Quantz 0.1.0 · Quantz Dark · TypeScript workspace with agent panel"
              priority
            />
          </HeroEnter>
        </div>
      </section>

      {/* Three facts */}
      <section className="border-b border-line/70 bg-panel/40">
        <div className="site-container grid gap-px py-0 sm:grid-cols-3">
          {[
            { title: 'Cloud by default', body: 'Code runs on workers and cloud environments. The editor runs wherever you open it.' },
            { title: 'Your keys, your models', body: 'Nineteen provider adapters, free community inference, or open GGUF weights on your own machine.' },
            { title: 'Open and self-hostable', body: 'Editor, API, relay and worker are in one repository under the MIT license. Run all of it yourself.' },
          ].map((item, index) => (
            <div key={item.title} className={`py-8 sm:px-7 sm:py-9 ${index > 0 ? 'border-t border-line/70 sm:border-l sm:border-t-0' : ''} ${index === 0 ? 'sm:pl-0' : ''}`}>
              <h2 className="text-[14px] font-medium text-ink">{item.title}</h2>
              <p className="mt-2 max-w-xs text-[13.5px] leading-relaxed text-muted">{item.body}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Inline editing */}
      <section className="border-b border-line/70">
        <div className="site-container py-20 sm:py-28">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
            <Reveal className="lg:col-span-5">
              <h2 className="max-w-sm text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
                Change code where it lives.
              </h2>
              <p className="mt-4 max-w-md text-[14.5px] leading-[1.7] text-muted">
                Select a function, describe the change in plain words, and Quantz proposes an edit in place. The
                proposal arrives as a patch with red and green lines, not as a rewritten file.
              </p>
              <ul className="mt-6 max-w-md space-y-2.5 text-[13.5px] leading-relaxed text-muted">
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Inline instructions understand the selection, the file and the language.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Accept or reject each hunk. Edit a proposal before you apply it.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Every AI edit takes a checkpoint. Revert or restore an earlier state from the timeline.
                </li>
              </ul>
              <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2.5 text-[12.5px] text-muted">
                <span className="inline-flex items-center gap-1.5">
                  <span className="kbd">Ctrl</span>
                  <span className="kbd">K</span>
                  Edit selection
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="kbd">Tab</span>
                  Accept suggestion
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="kbd">Esc</span>
                  Dismiss
                </span>
              </div>
            </Reveal>
            <Reveal className="lg:col-span-7" delay={0.05}>
              <Screenshot
                src="/screenshots/inline-edit.png"
                alt="An inline AI edit in the Quantz editor showing removed lines in red and added lines in green."
                caption="Inline edit · proposed patch with per-hunk controls"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* Cloud workspaces */}
      <section className="border-b border-line/70 bg-panel/30">
        <div className="site-container py-20 sm:py-28">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
            <Reveal className="order-2 lg:order-1 lg:col-span-7">
              <Screenshot
                src="/screenshots/cloud.png"
                alt="The Cloud Environments panel in Quantz listing a connected worker with operating system, CPU, memory, GPU, storage and installed tools."
                caption="Cloud Environments · connected worker with resource and tool inventory"
              />
            </Reveal>
            <Reveal className="order-1 lg:order-2 lg:col-span-5" delay={0.05}>
              <h2 className="max-w-sm text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
                A workstation that is not your laptop.
              </h2>
              <p className="mt-4 max-w-md text-[14.5px] leading-[1.7] text-muted">
                Quantz runs project code on infrastructure you control. Install the worker on a Linux, macOS or
                Windows machine and pair it with an eight-character code. The worker dials out; you do not open ports.
              </p>
              <ol className="mt-7 max-w-md space-y-4">
                {[
                  { title: 'Pair a machine', body: 'The worker reports its OS, CPU, memory, GPU, storage and installed toolchains.' },
                  { title: 'Work in the workspace', body: 'Files, terminals, builds, tests and language tools run on the worker. Structured requests are scoped to the workspace directory.' },
                  { title: 'Close the window', body: 'Background tasks, model downloads and agent runs continue on the worker. Reconnect from the desktop app or the browser.' },
                ].map((step, i) => (
                  <li key={step.title} className="flex gap-4 border-t border-line/70 pt-4">
                    <span className="mt-0.5 font-mono text-[11px] text-accent">0{i + 1}</span>
                    <div>
                      <h3 className="text-[13.5px] font-medium text-ink">{step.title}</h3>
                      <p className="mt-1 text-[13px] leading-relaxed text-muted">{step.body}</p>
                    </div>
                  </li>
                ))}
              </ol>
              <p className="mt-6 max-w-md font-mono text-[11.5px] leading-relaxed text-faint">
                Managed Linux workspaces are available through Vercel Sandbox when you supply your own Vercel
                credentials. No infrastructure is provisioned silently.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* AI modes */}
      <section className="border-b border-line/70">
        <div className="site-container py-20 sm:py-28">
          <Reveal className="max-w-2xl">
            <h2 className="text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
              Cloud, local or free. Chosen per message.
            </h2>
            <p className="mt-4 text-[14.5px] leading-[1.7] text-muted">
              The composer keeps two decisions separate: where inference runs, and where your project runs. Mix a
              cloud workspace with a local model, or a local folder with a hosted API.
            </p>
          </Reveal>

          <div className="mt-12 grid gap-12 lg:grid-cols-12 lg:gap-14">
            <div className="lg:col-span-6">
              <div className="border-t border-line">
                {modes.map((group) => (
                  <div key={group.group} className="border-b border-line/70 py-6 first:pt-5">
                    <div className="flex items-baseline gap-3">
                      <h3 className="text-[13px] font-medium text-ink">{group.group}</h3>
                      <span className="font-mono text-[11px] text-faint">
                        {group.items.length === 3 ? '3 modes' : '1 mode'}
                      </span>
                    </div>
                    <dl className="mt-4 space-y-4">
                      {group.items.map((item) => (
                        <div key={item.name} className="grid gap-1 sm:grid-cols-[140px_1fr] sm:gap-4">
                          <dt className="font-mono text-[12px] text-ink">{item.name}</dt>
                          <dd className="text-[13px] leading-relaxed text-muted">{item.detail}</dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                ))}
              </div>
              <div className="mt-6 flex items-center gap-2.5 text-[13px] text-muted">
                <Link to="/docs/providers" className="text-link">
                  Provider setup guides
                </Link>
                <span className="text-faint">·</span>
                <Link to="/docs/models" className="text-link">
                  Local model guide
                </Link>
              </div>
            </div>

            <Reveal className="lg:col-span-6" delay={0.05}>
              <Screenshot
                src="/screenshots/model-picker.png"
                alt="The Quantz model picker showing provider logos, model names, context windows, capabilities, favorites and recently used models."
                caption="Model picker · live catalogs, real provider logos, capabilities"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* Local inference */}
      <section className="border-b border-line/70 bg-panel/30">
        <div className="site-container py-20 sm:py-28">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
            <Reveal className="lg:col-span-7">
              <Screenshot
                src="/screenshots/local-model.png"
                alt="The Local AI Model manager in Quantz showing Hugging Face search results, GGUF quantizations, file sizes and hardware compatibility."
                caption="Local AI Model · Hugging Face search, quantization choice, fit check"
              />
            </Reveal>
            <Reveal className="lg:col-span-5" delay={0.05}>
              <h2 className="max-w-sm text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
                Download the weights. Run them yourself.
              </h2>
              <p className="mt-4 max-w-md text-[14.5px] leading-[1.7] text-muted">
                Search Hugging Face for coding models from Qwen, DeepSeek, StarCoder, CodeGemma, Granite and others.
                Pick a GGUF quantization, see its size and memory needs, then download it to the worker you selected.
              </p>
              <ul className="mt-6 grid max-w-md gap-x-6 gap-y-2.5 text-[13.5px] leading-relaxed text-muted sm:grid-cols-2">
                {[
                  'Pause, resume or cancel downloads',
                  'SHA-256 integrity checks',
                  'CPU threads and GPU offload',
                  'Download destination shown first',
                  'OpenAI-compatible llama.cpp server',
                  'Inference speed and token counts',
                ].map((item) => (
                  <li key={item} className="flex gap-2.5">
                    <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                    {item}
                  </li>
                ))}
              </ul>
              <p className="mt-6 max-w-md text-[13px] leading-relaxed text-faint">
                Multi-gigabyte models are never downloaded to your personal computer without your explicit choice.
              </p>
            </Reveal>
          </div>
        </div>
      </section>

      {/* Terminal */}
      <section className="border-b border-line/70">
        <div className="site-container py-20 sm:py-28">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
            <Reveal className="lg:col-span-5">
              <h2 className="max-w-sm text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
                The terminal is part of the workspace.
              </h2>
              <p className="mt-4 max-w-md text-[14.5px] leading-[1.7] text-muted">
                Real PTY sessions on the worker, rendered with xterm.js. Open several terminals, split them, search
                the scrollback and hand the output to the agent.
              </p>
              <ul className="mt-6 max-w-md space-y-2.5 text-[13.5px] leading-relaxed text-muted">
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Bash, Zsh, Fish and PowerShell, depending on the worker.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Runs, builds, tasks and tests run as background processes you can stop and reopen.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Mention <span className="font-mono text-[12px] text-ink">@terminal</span> in chat to include the last command output.
                </li>
              </ul>
            </Reveal>
            <Reveal className="lg:col-span-7" delay={0.05}>
              <Screenshot
                src="/screenshots/terminal.png"
                alt="The Quantz bottom panel showing terminal tabs, build output and problems next to the agent activity log."
                caption="Bottom panel · terminal, output, problems, ports and agent activity"
              />
            </Reveal>
          </div>
        </div>
      </section>

      {/* Git */}
      <section className="border-b border-line/70 bg-panel/30">
        <div className="site-container py-20 sm:py-28">
          <div className="grid items-center gap-10 lg:grid-cols-12 lg:gap-14">
            <Reveal className="order-2 lg:order-1 lg:col-span-7">
              <Screenshot
                src="/screenshots/git.png"
                alt="The Source Control panel in Quantz showing staged changes, a diff view, branches and AI-generated commit message."
                caption="Source control · staging, diff, branches and pull requests"
              />
            </Reveal>
            <Reveal className="order-1 lg:order-2 lg:col-span-5" delay={0.05}>
              <h2 className="max-w-sm text-balance text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink sm:text-[36px]">
                Review, branch, commit, push.
              </h2>
              <p className="mt-4 max-w-md text-[14.5px] leading-[1.7] text-muted">
                Quantz connects to your own GitHub account. Browse and clone repositories, stage changes hunk by
                hunk, read diffs and history, and open a pull request without leaving the editor.
              </p>
              <ul className="mt-6 max-w-md space-y-2.5 text-[13.5px] leading-relaxed text-muted">
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Branch, commit, push, pull and fetch run on the workspace that owns the repository.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Ask the agent to work on an issue in an isolated Git worktree and prepare a reviewable branch.
                </li>
                <li className="flex gap-3">
                  <span className="mt-[9px] h-1 w-1 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                  Commit message suggestions come from the actual staged diff.
                </li>
              </ul>
            </Reveal>
          </div>
        </div>
      </section>

      {/* Rest of the editor */}
      <section className="border-b border-line/70">
        <div className="site-container py-20 sm:py-24">
          <Reveal className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <h2 className="max-w-lg text-balance text-[26px] font-semibold leading-[1.12] tracking-[-0.025em] text-ink sm:text-[30px]">
              The rest of the editor earns its place too.
            </h2>
            <Link to="/docs" className="inline-flex shrink-0 items-center gap-1.5 text-[13px] text-muted transition-colors hover:text-ink">
              Read the documentation
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </Reveal>
          <div className="mt-10 grid border-t border-line sm:grid-cols-2 lg:grid-cols-4">
            {extras.map((item) => (
              <div key={item.title} className="border-b border-line/70 py-5 sm:pr-6 lg:border-r lg:px-6 lg:first:pl-0 lg:[&:nth-child(4n)]:border-r-0">
                <h3 className="text-[13.5px] font-medium text-ink">{item.title}</h3>
                <p className="mt-1.5 text-[12.5px] leading-relaxed text-muted">{item.detail}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Closing */}
      <section className="border-b border-line/70 bg-deep">
        <div className="site-container flex flex-col items-start justify-between gap-8 py-16 sm:flex-row sm:items-center sm:py-20">
          <div>
            <h2 className="text-balance text-[28px] font-semibold leading-[1.1] tracking-[-0.03em] text-ink sm:text-[34px]">
              Run it on your own terms.
            </h2>
            <p className="mt-2.5 max-w-lg text-[14px] leading-relaxed text-muted">
              Install Quantz on Windows, macOS or Linux, or open the browser editor. Connect a worker when you want
              your own compute.
            </p>
          </div>
          <div className="flex shrink-0 flex-wrap gap-2.5">
            <Link to="/download" className="btn-primary h-10 px-4 text-[13.5px]">
              <ArrowDownToLine className="h-4 w-4" aria-hidden="true" />
              Download
            </Link>
            <a href={SITE.ideUrl} className="btn-secondary h-10 px-4 text-[13.5px]">
              Open in browser
              <ArrowUpRight className="h-4 w-4 text-faint" aria-hidden="true" />
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
