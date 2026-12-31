import { DocHeader, DocSection } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';

const providerRows: Array<[string, string, string, string]> = [
  ['OpenAI', 'Bearer', 'https://api.openai.com/v1', 'Models listed from /models.'],
  ['Anthropic', 'x-api-key', 'https://api.anthropic.com/v1', 'Requires anthropic-version header; browser requests add the direct-browser header.'],
  ['Google Gemini', 'x-goog-api-key', 'https://generativelanguage.googleapis.com/v1beta', 'Models filtered to those that support generateContent.'],
  ['OpenRouter', 'Bearer', 'https://openrouter.ai/api/v1', 'Public model catalog with live pricing in USD per million tokens.'],
  ['DeepSeek', 'Bearer', 'https://api.deepseek.com', 'OpenAI-compatible chat completions; reasoning content is surfaced separately.'],
  ['Groq', 'Bearer', 'https://api.groq.com/openai/v1', 'Models include context window and active status from the provider.'],
  ['Mistral', 'Bearer', 'https://api.mistral.ai/v1', 'Model capabilities read from the provider catalog.'],
  ['xAI', 'Bearer', 'https://api.x.ai/v1', 'OpenAI-compatible.'],
  ['Together AI', 'Bearer', 'https://api.together.xyz/v1', 'Context length and pricing from the provider catalog.'],
  ['Fireworks AI', 'Bearer', 'https://api.fireworks.ai/inference/v1', 'OpenAI-compatible.'],
  ['Cerebras', 'Bearer', 'https://api.cerebras.ai/v1', 'OpenAI-compatible.'],
  ['Cohere', 'Bearer', 'https://api.cohere.com', 'Native v2 chat API and streaming events.'],
  ['Hugging Face', 'Bearer', 'https://router.huggingface.co/v1', 'Inference Providers router. Public ungated models can also run through Local AI Model mode.'],
  ['Azure OpenAI', 'api-key', 'https://{resource}.openai.azure.com/openai', 'Needs resource name, API version and either a deployment or model name.'],
  ['Amazon Bedrock', 'AWS SigV4', 'https://bedrock-runtime.{region}.amazonaws.com', 'Needs access key, secret key and region. Uses the Converse API.'],
  ['Cloudflare Workers AI', 'Bearer', 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1', 'Needs the account ID.'],
  ['Ollama', 'None by default', 'http://localhost:11434/v1', 'OpenAI-compatible endpoint on your machine or worker.'],
  ['llama.cpp', 'None by default', 'http://localhost:8080/v1', 'llama-server. Also used by Local AI Model mode.'],
  ['Custom OpenAI-compatible', 'Bearer or none', 'Your URL', 'Custom base URL, headers and optional key.'],
];

export function Providers() {
  return (
    <article>
      <DocHeader
        title="Providers and API keys"
        description="Use your own keys with nineteen providers, or choose free and local inference. Quantz reads each provider's live model catalog and shows only what the provider reports."
      />

      <DocSection title="How API Key Mode works">
        <p>
          Open <strong>AI Models</strong> in the activity bar, or select <code>API Key Mode</code> in the composer and
          choose <strong>Add credential</strong>. A credential holds a name, the provider, your key, an optional custom
          base URL and optional headers.
        </p>
        <ul>
          <li><strong>Test connection</strong> calls the provider and reports latency and the number of models it returned.</li>
          <li><strong>Model catalogs</strong> are fetched from the provider. Quantz does not ship invented model names or prices.</li>
          <li><strong>Capabilities</strong> such as context window, tools, vision, reasoning and pricing appear only when the provider reports them. Unknown values stay empty.</li>
          <li><strong>Task assignment</strong> lets you set a default model, a model per task (chat, inline edit, commit messages) and a fallback provider.</li>
          <li><strong>Spending limits</strong> are checked against recorded usage when the provider supplies prices.</li>
        </ul>
      </DocSection>

      <DocSection title="Where keys are stored">
        <p>
          Keys never go into your repository, the frontend bundle, logs or prompts. In the browser they are kept in an
          encrypted local vault (AES-256-GCM with a key derived from your vault passphrase). On desktop the vault is
          protected by the operating system credential store. If you sync settings through a Quantz backend, only the
          ciphertext is uploaded.
        </p>
        <p>
          Requests using your key are sent either directly from the editor or through the stateless Quantz proxy when a
          provider blocks browser origins. The proxy forwards the request and does not store headers or bodies.
        </p>
      </DocSection>

      <DocSection title="Supported providers">
        <table>
          <thead>
            <tr>
              <th>Provider</th>
              <th>Authentication</th>
              <th>Default base URL</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            {providerRows.map(([name, auth, base, notes]) => (
              <tr key={name}>
                <td className="whitespace-nowrap text-ink">{name}</td>
                <td className="whitespace-nowrap font-mono text-[12px]">{auth}</td>
                <td className="break-all font-mono text-[12px]">{base}</td>
                <td>{notes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </DocSection>

      <DocSection title="Provider-specific setup">
        <h3>Azure OpenAI</h3>
        <p>
          Enter the resource name (or a full custom base URL), the API version (default <code>2024-10-21</code>) and a
          deployment name. Chat requests go to{' '}
          <code>/openai/deployments/&#123;deployment&#125;/chat/completions</code>. If you leave the deployment empty,
          the selected model ID is used as the deployment name.
        </p>
        <h3>Amazon Bedrock</h3>
        <p>
          Enter an access key ID, secret access key, optional session token and region. Requests are signed with AWS
          Signature Version 4 in the browser using WebCrypto. Model IDs come from the Bedrock control-plane{' '}
          <code>foundation-models</code> listing and include cross-region inference profile IDs when the provider
          returns them.
        </p>
        <h3>Cloudflare Workers AI</h3>
        <p>
          Enter your account ID and a Workers AI API token. The model list is read from the Workers AI search endpoint
          and filtered to text-generation models.
        </p>
        <h3>Ollama and llama.cpp</h3>
        <p>
          Both expose OpenAI-compatible endpoints. Use <code>http://localhost:11434/v1</code> for Ollama and{' '}
          <code>http://localhost:8080/v1</code> for llama-server. For a browser IDE, use the address of a worker or
          tunnel that can reach them. No API key is required unless you configured one.
        </p>
        <h3>Custom OpenAI-compatible endpoints</h3>
        <p>
          Enter the base URL (ending before <code>/chat/completions</code>), an optional key and optional headers. If the
          endpoint has no <code>/models</code> route, type the model ID manually. Custom endpoints are called directly
          from the editor, so the server must allow your origin.
        </p>
      </DocSection>

      <DocSection title="Free API">
        <p>
          <code>Free API</code> is for inference services that do not need your personal key. It is separate from API
          Key Mode and clearly labelled in the composer.
        </p>
        <ul>
          <li>
            <strong>AI Horde</strong> — anonymous requests to its OpenAI-compatible endpoint at{' '}
            <code>https://oai.aihorde.net/v1</code>. Models, worker counts and queue length are discovered live. Requests
            wait in a community queue and can be cancelled. Limits set by AI Horde and its volunteers apply.
          </li>
          <li>
            <strong>Hugging Face Gradio Spaces</strong> — enter the URL of a public Space. Quantz reads its API schema
            with <code>@gradio/client</code> and calls a compatible endpoint. Spaces sleep and change; availability
            depends on their owners.
          </li>
          <li>
            <strong>Custom Free Endpoint</strong> — a display name, URL, model ID, OpenAI-compatible protocol, streaming
            switch, timeout, discovery path and optional request mapping. No API key field is required.
          </li>
          <li>
            <strong>Puter</strong> — offered as a separately labelled account-based option. It is not anonymous
            inference: it requires a signed-in Puter account and is subject to Puter&apos;s terms.
          </li>
        </ul>
        <p>
          Community inference runs on other people&apos;s hardware. Prompts you send there leave your machine, so do not
          send confidential code. Quantz sends only the context you attach, never a whole repository automatically.
        </p>
      </DocSection>

      <CodeBlock
        filename="AI Horde — check models without a key"
        code={`curl -s https://oai.aihorde.net/v1/models | head -c 400`}
      />

      <DocSection title="Reasoning, tools and streaming">
        <p>
          Each credential or model setting lets you control temperature, maximum output tokens, context length, reasoning
          effort, streaming and tool calling. Providers that return reasoning content (DeepSeek, OpenRouter, Anthropic
          thinking blocks, Gemini thought parts) show it as a collapsed summary above the answer.
        </p>
        <p>
          If a request fails, Quantz classifies the error, shows the provider message and retries transient failures
          with backoff when streaming has not started.
        </p>
      </DocSection>
    </article>
  );
}
