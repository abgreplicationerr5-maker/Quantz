import { PageIntro } from '../components/PageIntro';
import { SITE } from '../lib/site';

const UPDATED = 'December 31, 2026';

export function Privacy() {
  return (
    <>
      <PageIntro title="Privacy policy" description={`How Quantz handles data. Last updated ${UPDATED}.`} />
      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-14">
          <div className="prose-q max-w-docs">
            <p>
              Quantz is an open-source code editor with a self-hostable backend. This policy describes the public
              website and the hosted services operated for this project. If you run your own Quantz API, worker or
              editor build, the operator of that deployment controls its data.
            </p>

            <h2>What this website collects</h2>
            <p>
              The public website is a static application. It does not set advertising cookies, run analytics scripts
              or fingerprint visitors. Your browser contacts these third parties directly when you use certain pages:
            </p>
            <ul>
              <li>The GitHub API, to list releases and assets on the download, releases and changelog pages.</li>
              <li>Supabase Auth, when you sign in or create an account on the account page.</li>
              <li>Public health endpoints (GitHub, Supabase, AI Horde, Hugging Face, Vercel) when you open the service status page.</li>
            </ul>
            <p>Those requests include your IP address and standard HTTP headers, as any web request does.</p>

            <h2>Accounts</h2>
            <p>
              Account registration, sign-in, email verification and password reset are handled by Supabase Auth. We
              store your email address, display name, user ID and account timestamps. If you sign in with GitHub, your
              GitHub profile identifier and email are used to create or link your account. We do not receive your
              GitHub password.
            </p>
            <p>
              When you are signed in, the editor can sync settings, conversations, workspace records, checkpoints and
              usage records to your Quantz backend. You can export or delete this data from the editor or by
              contacting the maintainer.
            </p>

            <h2>API keys and provider credentials</h2>
            <p>
              Provider keys you add in the editor belong to you. They are stored on your device in encrypted form (or
              in the operating system credential store on desktop). If you enable sync, the server stores only
              ciphertext that your browser encrypted with a key derived from your vault passphrase. Quantz cannot read
              those keys. Inference requests that use a key travel to the provider either directly from your browser
              or through the stateless Quantz proxy, which forwards the request and does not log headers or prompt
              bodies.
            </p>

            <h2>Your code and prompts</h2>
            <p>
              Quantz does not send your code anywhere unless you choose a destination. What is sent depends on the AI
              mode you select:
            </p>
            <ul>
              <li><strong>API Key Mode:</strong> the context you attach and your prompt go to the provider you picked, under that provider&apos;s terms and privacy policy.</li>
              <li><strong>Free API:</strong> the prompt goes to a community or anonymous provider such as AI Horde, a public Gradio Space or a custom endpoint you configured. Other people operate that infrastructure; do not send confidential code to it.</li>
              <li><strong>Local AI Model:</strong> prompts go to the llama.cpp server on the worker you selected. They do not leave that machine.</li>
              <li><strong>Cloud Environment:</strong> prompts go to the model provider you configured for the workspace; project commands run inside that workspace.</li>
            </ul>
            <p>
              Files that look like secrets (<code>.env</code>, private keys, credential files) are excluded from
              indexing and AI context by default, and credential-shaped strings are redacted before a request is sent.
            </p>

            <h2>Workers and cloud environments</h2>
            <p>
              Quantz workers open outbound connections to a relay you configure. Device tokens are stored hashed on the
              relay. The relay forwards structured requests and responses between your editor and your worker; it does
              not store file contents. If you use Vercel Sandbox, infrastructure runs in your Vercel account under
              Vercel&apos;s terms.
            </p>

            <h2>Third-party services</h2>
            <p>
              Providers you configure (for example OpenAI, Anthropic, Google, GitHub, Vercel, Supabase, Hugging Face)
              process data under their own policies. Review them before connecting an account or entering a key.
            </p>

            <h2>Data retention and deletion</h2>
            <p>
              Account data is kept while your account exists. Deleting your account removes your profile, settings,
              conversations, workspaces, synced secrets and vault records from the Quantz backend. Backups and server
              logs, where present, expire on the operator&apos;s normal schedule.
            </p>

            <h2>Contact</h2>
            <p>
              Questions or requests about this policy can be opened as an issue at{' '}
              <a href={SITE.issuesUrl} target="_blank" rel="noreferrer">
                {SITE.issuesUrl.replace('https://', '')}
              </a>
              .
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
