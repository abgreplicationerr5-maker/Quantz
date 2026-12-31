import { DocHeader, DocSection } from './DocHeader';
import { CodeBlock } from '../../components/CodeBlock';

const quants: Array<[string, string, string]> = [
  ['Q4_K_M', 'Default choice for most machines', 'Noticeably smaller than F16 with a modest quality loss. A 7B model is usually around 4–5 GB.'],
  ['Q5_K_M', 'When memory allows a little more', 'Closer to full precision, larger download and higher memory use than Q4_K_M.'],
  ['Q8_0', 'Near-lossless', 'Roughly half the size of F16. Best when RAM or VRAM is plentiful.'],
  ['Q3_K_M / Q2_K', 'Tight memory budgets', 'Useful for small machines and small models. Expect a visible quality drop, especially on code.'],
  ['F16 / BF16', 'Maximum fidelity', 'Largest files. Rarely worth it for local coding models unless you have a large GPU.'],
];

export function Models() {
  return (
    <article>
      <DocHeader
        title="Local AI models"
        description="Local AI Model mode searches Hugging Face, downloads GGUF weights to a machine you choose and runs them with llama.cpp. The weights you selected are the weights that answer."
      />

      <DocSection title="Where a model lives and runs">
        <p>
          Before any download starts, Quantz shows the execution target, its available memory and storage, and the
          destination directory. There are two possible targets:
        </p>
        <ul>
          <li>
            <strong>A connected worker</strong> — the default. Downloads go to the worker&apos;s data directory and
            inference runs on the worker&apos;s CPU and GPU. This is the recommended path for people using a laptop.
          </li>
          <li>
            <strong>This computer or browser</strong> — only when you explicitly choose it. In a browser it stores the
            file in local browser storage; in the desktop app it uses the local worker. Quantz never silently downloads
            multi-gigabyte models to your personal computer.
          </li>
        </ul>
        <p>
          <code>Local AI Model</code> never falls back to a commercial API. If llama-server is missing or the model fails
          to load, the error is shown and the request is not sent anywhere else.
        </p>
      </DocSection>

      <DocSection title="Searching Hugging Face">
        <p>
          The Local AI Model manager queries the public Hugging Face Hub API. You can search by name or family (for
          example <code>Qwen2.5-Coder</code>, <code>DeepSeek-Coder</code>, <code>StarCoder2</code>, <code>CodeGemma</code>,{' '}
          <code>Granite Code</code>, <code>Devstral</code>) and filter to GGUF repositories.
        </p>
        <p>Selecting a repository shows:</p>
        <ul>
          <li>The model card description, parameter count, license and tags, when the repository publishes them.</li>
          <li>Every GGUF file with its exact size in bytes, so you can pick a quantization before committing to a download.</li>
          <li>A compatibility check against the target machine: fits comfortably, tight, or too large for RAM/VRAM/storage.</li>
        </ul>
        <p>
          A known public example is{' '}
          <a href="https://huggingface.co/Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF" target="_blank" rel="noreferrer">
            Qwen/Qwen2.5-Coder-1.5B-Instruct-GGUF
          </a>
          . Some models are gated by their authors and need a Hugging Face token before they can be downloaded. Public
          ungated models do not need any key.
        </p>
      </DocSection>

      <CodeBlock
        filename="Search the Hub for GGUF coding models"
        code={`curl -s "https://huggingface.co/api/models?search=Qwen2.5-Coder&filter=gguf&sort=downloads&direction=-1&limit=10" \\
  | jq -r '.[] | "\\(.id)  \\u2193 \\(.downloads)"'`}
      />

      <DocSection title="Choosing a quantization">
        <p>
          Quantization trades file size and memory for accuracy. Names follow the GGUF convention: <code>Q</code> is
          quantized, the number is the bit width, and <code>_K_M</code> describes the mixed-precision scheme. File sizes
          differ per model and per repository; always trust the size shown in the file list.
        </p>
        <table>
          <thead>
            <tr>
              <th>Format</th>
              <th>When to use it</th>
              <th>What to expect</th>
            </tr>
          </thead>
          <tbody>
            {quants.map(([name, when, expect]) => (
              <tr key={name}>
                <td className="whitespace-nowrap font-mono text-[12px] text-ink">{name}</td>
                <td>{when}</td>
                <td>{expect}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>
          Avoid split files (<code>00001-of-00002</code>) in the picker unless the repository ships a single-file
          option; Quantz lists single-file GGUF weights first.
        </p>
      </DocSection>

      <DocSection title="Memory and hardware checks">
        <p>
          The compatibility check uses the worker&apos;s reported total and free memory, GPU and VRAM, and free storage.
          As a rule of thumb, a quantized model needs its file size plus roughly 15–25% for runtime overhead, plus the
          key/value cache for the context length you choose.
        </p>
        <ul>
          <li><strong>Fits comfortably</strong> — enough free memory with headroom for the context cache.</li>
          <li><strong>Tight</strong> — the file fits but leaves little room; reduce context length or use a smaller quantization.</li>
          <li><strong>Too large</strong> — needs more RAM/VRAM than the target reports, or more free disk space than exists.</li>
        </ul>
        <p>
          These checks are estimates based on sizes and reported hardware. Actual memory use depends on llama.cpp and the
          context you configure.
        </p>
      </DocSection>

      <DocSection title="Downloading">
        <ul>
          <li>Downloads stream to the worker&apos;s model directory and report real bytes received, speed and remaining size.</li>
          <li><strong>Pause and resume</strong> continue from the last byte with HTTP Range requests. <strong>Cancel</strong> removes the partial file.</li>
          <li>When the download completes, Quantz checks the file size and verifies SHA-256 against the LFS object hash published by Hugging Face when one is available.</li>
          <li>You can import a custom GGUF file that already exists on the worker, or remove downloaded models at any time.</li>
        </ul>
      </DocSection>

      <DocSection title="Loading and inference">
        <p>
          Loading a model starts <code>llama-server</code> on the worker with your settings and returns its local
          endpoint. Quantz then calls that server&apos;s OpenAI-compatible chat completions API, the same way it calls
          any other provider, and shows token counts and timing from the server response.
        </p>
        <table>
          <thead>
            <tr>
              <th>Setting</th>
              <th>Meaning</th>
            </tr>
          </thead>
          <tbody>
            <tr><td><code>contextSize</code></td><td>Context window in tokens (<code>-c</code>). Larger values use more memory.</td></tr>
            <tr><td><code>gpuLayers</code></td><td>Number of layers offloaded to the GPU (<code>-ngl</code>). <code>0</code> keeps everything on the CPU.</td></tr>
            <tr><td><code>threads</code></td><td>CPU threads (<code>-t</code>). A good default is the number of physical cores.</td></tr>
            <tr><td><code>port</code></td><td>Port for llama-server on the worker, chosen automatically when omitted.</td></tr>
          </tbody>
        </table>
        <p>
          Unloading a model stops the llama-server process and frees its memory. Only one model is kept loaded per
          worker at a time by default.
        </p>
      </DocSection>

      <DocSection title="llama.cpp requirements">
        <p>
          The worker looks for <code>llama-server</code> in this order: the <code>--llama-server</code> flag or{' '}
          <code>QUANTZ_LLAMA_SERVER</code> environment variable, the worker data directory, then <code>PATH</code>.
          Install a current release of llama.cpp for the worker&apos;s operating system, or set the path explicitly.
        </p>
      </DocSection>

      <CodeBlock
        filename="Start a worker with a specific llama-server binary"
        code={`QUANTZ_LLAMA_SERVER=/opt/llama.cpp/llama-server \\
quantz-worker serve --listen 127.0.0.1:8790 --token "$TOKEN" --workspace ~/projects

# Load a downloaded model (the editor does this for you)
# POST RPC "models.load" { "modelId": "Qwen2.5-Coder-1.5B-Instruct-Q4_K_M.gguf", "contextSize": 8192, "gpuLayers": 0, "threads": 8 }`}
      />

      <DocSection title="Common problems">
        <ul>
          <li><strong>llama-server not found</strong> — install llama.cpp on the worker or pass <code>--llama-server</code>.</li>
          <li><strong>The process exits while loading</strong> — the model needs more memory than the machine has. Use a smaller quantization, lower the context size, or raise GPU layers only when VRAM is available.</li>
          <li><strong>Very slow generation on CPU</strong> — normal for large models on CPU. Try a 1.5B–7B Q4_K_M model, set threads to physical core count, or move the worker to a machine with a GPU.</li>
          <li><strong>Gated repository download fails</strong> — the model author requires accepting a license on Hugging Face and a token with access.</li>
        </ul>
      </DocSection>
    </article>
  );
}
