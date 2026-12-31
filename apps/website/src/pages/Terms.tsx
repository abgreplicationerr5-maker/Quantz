import { PageIntro } from '../components/PageIntro';
import { SITE } from '../lib/site';

const UPDATED = 'December 31, 2026';

export function Terms() {
  return (
    <>
      <PageIntro title="Terms of use" description={`The terms for using Quantz and this website. Last updated ${UPDATED}.`} />
      <section className="border-b border-line/70">
        <div className="site-container py-10 sm:py-14">
          <div className="prose-q max-w-docs">
            <p>
              Quantz is open-source software released under the MIT License. These terms cover your use of the hosted
              website, browser editor and any Quantz-operated relay or API endpoints. The source code itself is
              governed by the license in the repository.
            </p>

            <h2>The software</h2>
            <p>
              Quantz is provided “as is”, without warranty of any kind, express or implied. The authors are not liable
              for data loss, lost profits, infrastructure costs or damages arising from use of the software. Keep
              backups of your work and review AI-generated changes before you commit or deploy them.
            </p>

            <h2>Your accounts and keys</h2>
            <p>
              You are responsible for the credentials you add to Quantz, for keeping them confidential and for all
              usage, fees and limits they incur with their providers. Do not share API keys or provider credentials
              that you are not authorized to use. Notify the maintainer if you believe a credential was exposed.
            </p>

            <h2>Acceptable use</h2>
            <p>You may not use Quantz or its hosted endpoints to:</p>
            <ul>
              <li>Break the law, infringe rights or distribute malware.</li>
              <li>Attack, overload or probe systems without authorization, including the Quantz proxy, relay or worker pairing endpoints.</li>
              <li>Abuse free or community inference providers, circumvent their limits, or submit content that violates their terms.</li>
              <li>Resell access to shared endpoints as if they were your own service.</li>
            </ul>
            <p>
              Relay and proxy endpoints may be rate-limited, logged for abuse prevention, or suspended to protect the
              service and other users.
            </p>

            <h2>Third-party services</h2>
            <p>
              Quantz connects to services you choose, including AI model providers, GitHub, Vercel, Supabase, Hugging
              Face, AI Horde, community Gradio Spaces and your own machines. Your use of each service is governed by
              its own terms. Quantz does not control and is not responsible for those services, their availability,
              their output or their charges.
            </p>

            <h2>AI output</h2>
            <p>
              Models can produce incorrect, insecure or incomplete code. Inline edits, agent changes and shell commands
              are proposals until you accept them. Commands run with the permissions of the worker or environment you
              connected, so grant access deliberately.
            </p>

            <h2>Availability and changes</h2>
            <p>
              Hosted services may change or be discontinued at any time. Because Quantz is open source, you can run the
              full stack yourself. Material changes to these terms will be reflected by the “last updated” date on
              this page.
            </p>

            <h2>Contact</h2>
            <p>
              Open an issue at{' '}
              <a href={SITE.issuesUrl} target="_blank" rel="noreferrer">
                {SITE.issuesUrl.replace('https://', '')}
              </a>{' '}
              for questions about these terms.
            </p>
          </div>
        </div>
      </section>
    </>
  );
}
