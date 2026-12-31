# Security policy

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes |
| Older | No |

## Report a vulnerability

Do not open a public issue for a security problem.

Use the **Security** tab of the repository and choose **Report a vulnerability** to open a private advisory:

https://github.com/abgreplicationerr5-maker/Quantz/security/advisories/new

Include:

- the affected component (web IDE, desktop app, API, relay, worker, proxy, website),
- the version or commit,
- steps to reproduce,
- the impact you expect,
- any proof-of-concept code or logs, with secrets removed.

You can expect an initial reply within a few days. Please give us time to ship a fix before you publish details.

## Scope

In scope:

- **Worker jail escape.** Reading, writing or deleting files outside the workspace root, including symlink and `..` traversal tricks.
- **Worker or relay authentication bypass.** Connecting without a valid token, enrolling with a used or expired pairing code, or taking over another device's relay session.
- **Relay isolation.** Delivering frames to a different device, user or workspace, or reading another user's traffic.
- **Secret exposure.** Reading another user's vault blob, API secrets, audit log or usage records through the self-hosted API or Supabase REST without authorization.
- **Row-level security gaps** in `supabase/migrations/20261231000001_init.sql`.
- **Proxy abuse.** Using `apps/api/vercel/api/proxy.js` to reach hosts outside its allowlist, to reach internal networks, or to make it reflect credentials.
- **Script injection** in the website, editor, or release pipeline.
- **Vault weaknesses.** Recovering plaintext provider keys from the encrypted blob without the passphrase, or weaknesses in the AES-256-GCM construction in `packages/ai/src/vault.ts`.

Out of scope:

- Missing hardening headers that do not lead to a concrete attack.
- Reports from automated scanners without a working proof of concept.
- Attacks that need a already-compromised device, browser profile or worker host.
- Provider-side incidents (OpenAI, Anthropic, AI Horde and others). Report those to the provider.
- Unsigned desktop binaries. Builds are unsigned by design in this release; verify checksums before you install.

## Design notes for reviewers

- **Vault.** Keys are encrypted in the browser or desktop app with AES-256-GCM. The key is derived from the user's vault passphrase. The ciphertext is stored in `vault_items` (Quantz Cloud) or in the API `v1/vault` record. Neither stores the passphrase or the derived key.
- **Self-hosted API secrets.** Workspace secret values are encrypted at rest with AES-256-GCM using a key derived from `QUANTZ_API_SECRET`. List endpoints return metadata only; reveals are written to the workspace audit log.
- **Worker tokens.** Pairing codes are 8 characters and expire after 10 minutes. Enrollment returns a device id and token once. The relay stores only a hash of the device token. Revoking a device closes its socket.
- **Workspace confinement.** The worker resolves every filesystem path against the workspace root and rejects escapes after symlink resolution.
- **Stateless proxy.** `apps/api/vercel/api/proxy.js` accepts only HTTPS URLs on an allowlist of provider hosts (plus Bedrock runtime host patterns), rejects credentials in URLs and non-443 ports, strips hop-by-hop and cookie headers, limits body size to 4 MB, and does not store or log request bodies or headers. Local worker endpoints are never proxied.
- **Agent approvals.** Destructive agent actions ask for approval in the chat panel before they run. The agent loop also guards against reading secret files into prompts (`packages/agent/src/secret-guard.ts`).

## Safe defaults for operators

- Set a long random `QUANTZ_API_SECRET` in production. Without it the API generates an ephemeral secret.
- Restrict `QUANTZ_ALLOWED_ORIGINS` to the exact origins that use your API.
- Set `QUANTZ_DEV_EMAIL=false` and configure `RESEND_API_KEY` in production so verification and reset codes are not returned in API responses.
- Serve the API behind TLS (Caddy or another reverse proxy). Use `https://` and `wss://` URLs.
- Back up the SQLite data directory `QUANTZ_API_DATA_DIR`; it holds accounts, encrypted secrets and device records.
- Keep `HF_TOKEN`, provider keys and `VERCEL_TOKEN` in environment variables or the vault, never in committed files.

## Disclosure

We credit reporters in the advisory unless you prefer otherwise. We publish advisories after a fix is available.
