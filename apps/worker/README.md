# Quantz worker

A single static binary that connects a development machine (Linux, macOS, Windows) to Quantz.
The IDE talks to it over one JSON WebSocket using the protocol in
`packages/shared/src/protocol.ts` (`internal/protocol` mirrors the same frames).

## Commands

```sh
# Direct WebSocket server on your machine or LAN (token-authenticated)
quantz-worker serve --listen 127.0.0.1:8790 --token "$TOKEN" --workspace ~/code

# Redeem a one-time pairing code from the Quantz app (saves ~/.quantz-worker/worker.json, mode 0600)
quantz-worker enroll --api https://your-quantz-api --code ABCD-1234 --name "Office workstation"

# Connect outbound to the relay (uses the saved enrollment; reconnects with backoff)
quantz-worker connect --workspace ~/code

# Inspect hardware, tools, workspace jail and llama.cpp availability
quantz-worker doctor
```

Environment variables: `QUANTZ_RELAY_URL`, `QUANTZ_WORKER_WORKSPACE`, `QUANTZ_WORKER_DATA_DIR`,
`QUANTZ_LLAMA_SERVER` (path to `llama-server`), `HF_TOKEN` (optional, for gated Hugging Face repos).

## What it does

- **Files** – list, read, write (atomic), mkdir, rename, delete, watch. Every path is confined to
  the workspace jail; symlink escapes and `..` traversal are rejected.
- **Commands and terminals** – one-shot commands with timeout and captured output, background
  commands with streamed output events, and real PTYs (via `creack/pty`) with resize support.
  On Windows, terminals use a pipe-based shell fallback (no resize).
- **Search** – regex or literal grep honoring `.gitignore`, `.quantzignore` and default excludes.
- **Git** – status, diff, log, branches, branch create, checkout, add, unstage, commit, push, pull,
  fetch, clone, init, show, blame, merge (reports conflicts), remotes.
- **Local models** – Hugging Face GGUF downloads with Range resume, pause/resume/cancel,
  SHA-256 verification (from the request or the HF LFS object id), sidecar metadata, removal,
  and loading through `llama-server` (128.0.0.1, health-checked, CPU threads / context / GPU layers).
  **No model is ever downloaded unless a client explicitly requests it.**
- **Inference forwarding** – `infer.chat` sends an OpenAI-compatible streaming chat request to an already
  loaded llama-server (the model id, or `active` for the most recently loaded model) and emits
  `infer.delta`, `infer.reasoning`, `infer.tool_call`, `infer.usage`, `infer.done` and `infer.error`
  events. `infer.cancel` aborts one request; unloading or removing a model cancels its in-flight
  requests. The selected weights always answer: there is no fallback to a hosted API. If the worker
  was started with a key in `QUANTZ_LLAMA_API_KEY` (or `LLAMA_API_KEY`), it is sent as a bearer token.
- **Database** – read/write SQL over a user-supplied PostgreSQL URL with row limits, timeouts and
  password-redacted errors.

## Build and test

```sh
go test ./...
go build -o bin/quantz-worker ./cmd/quantz-worker
```

Cross-compilation works with `CGO_ENABLED=0` for linux/amd64, linux/arm64, darwin/amd64,
darwin/arm64 and windows/amd64. Release builds are produced by `.github/workflows/release.yml`.
