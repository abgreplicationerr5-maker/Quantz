# Quantz desktop

Tauri 2 shell around the shared Quantz editor (`@quantz/editor`). The same React
frontend runs in `apps/web` (browser) and here. The desktop shell adds native
capabilities: window management, native menus, file system access without the
browser sandbox, local process execution, real PTYs, OS credential storage and
updates.

## Layout

```
apps/desktop/
  index.html, vite.config.ts, tsconfig.json, package.json
  src/main.tsx            mounts QuantzEditorRoot from @quantz/editor
  src-tauri/
    Cargo.toml            Rust crate `quantz` (lib quantz_lib)
    build.rs
    tauri.conf.json       app, window (decorations: false), bundle, plugin config
    capabilities/default.json  permissions for the main window
    icons/                source.svg, source.png + generated icns/ico/png set
    src/main.rs           entry point
    src/lib.rs            builder, plugins, menu events, command registration
    src/menu.rs           native menus (emit `menu://action`)
    src/fs_ops.rs         fs_list/read/write/mkdir/rename/delete/exists
    src/proc.rs           run_program (no shell, timeout, 8 MiB output cap)
    src/pty.rs            portable-pty sessions + `pty://data` / `pty://exit` events
    src/keyring_cmds.rs   OS credential store via `keyring`
    src/util.rs           desktop_info
```

## Commands

```bash
npm run dev -w @quantz/desktop        # Vite dev server on http://localhost:1420
npm run build -w @quantz/desktop      # typecheck + dist/
npm run tauri:dev -w @quantz/desktop  # cargo run (needs Rust >= 1.77.2)
npm run tauri:build -w @quantz/desktop
```

Icons were produced with `npx @tauri-apps/cli icon src-tauri/icons/source.png -o src-tauri/icons`
from the hand-drawn 1024 px source (`source.png` and `source.svg`).

## Rust bridge (invoke commands)

Tauri converts JS camelCase argument keys to snake_case Rust parameters.

| Command | Arguments (JS) | Result |
| --- | --- | --- |
| `desktop_info` | – | `{ os, arch, version, homeDir }` |
| `fs_list` | `{ path }` | `[{ path, name, type: "file"\|"dir", size?, mtimeMs? }]` (dirs first) |
| `fs_read` | `{ path, maxBytes? }` | `{ content, encoding: "utf8"\|"base64", size, mtimeMs }` (32 MiB default cap) |
| `fs_write` | `{ path, content, encoding? }` | `{ size, mtimeMs }` — atomic temp file + rename, creates parents |
| `fs_mkdir` | `{ path }` | `null` (recursive) |
| `fs_rename` | `{ from, to }` | `null` — fails if `to` exists |
| `fs_delete` | `{ path, recursive? }` | `null` — symlink-safe |
| `fs_exists` | `{ path }` | `boolean` |
| `run_program` | `{ program, args?, cwd?, env?, timeoutMs? }` | `{ exitCode, stdout, stderr, durationMs, timedOut }` — no shell; timeout exit code 124 |
| `pty_spawn` | `{ cols?, rows?, cwd?, shell?, env? }` | `{ id, shell }` |
| `pty_write` | `{ id, data }` | `null` |
| `pty_resize` | `{ id, cols, rows }` | `null` |
| `pty_kill` | `{ id }` | `null` |
| `keyring_set` | `{ service, account, secret }` | `null` |
| `keyring_get` | `{ service, account }` | `string \| null` |
| `keyring_delete` | `{ service, account }` | `null` |

Events emitted by Rust and listened to with `@tauri-apps/api/event`:

- `menu://action` — payload is the menu item id (custom items only, see `src/menu.rs`).
  `minimize`, `toggle_maximize` and `close_window` are handled inside Rust.
- `pty://data` — `{ id, data }`
- `pty://exit` — `{ id, code }`

Menu ids: `settings`, `check_updates`, `new_file`, `open_folder`, `open_workspace`,
`save`, `save_all`, `close_window`, `find`, `replace`, `command_palette`,
`toggle_sidebar`, `toggle_activity_bar`, `toggle_chat`, `toggle_terminal`,
`toggle_bottom_panel`, `zoom_in`, `zoom_out`, `zoom_reset`, `go_back`,
`go_forward`, `go_to_file`, `go_to_symbol`, `go_to_line`, `run`, `debug`, `stop`,
`run_task`, `minimize`, `toggle_maximize`, `shortcuts`, `docs`, `report_issue`,
`about`.

Window controls are called from JS with `getCurrentWindow()` (`@tauri-apps/api/window`):
`minimize()`, `toggleMaximize()`, `close()`, `startDragging()`. The capability
file grants exactly these window permissions.

## Credentials

`keyring_set/get/delete` store values in the OS credential store: macOS Keychain,
Windows Credential Manager, or Linux Secret Service (pure-Rust zbus client, so no
libdbus headers are needed to build). Each call runs on a dedicated short-lived
thread to avoid blocking the UI and to avoid the zbus/tokio main-thread deadlock
noted in the keyring documentation. On headless Linux with no Secret Service
daemon, the command returns an error; the editor falls back to its encrypted
vault.

## Updates

`tauri.conf.json` leaves `bundle.createUpdaterArtifacts` off and ships without a signing
public key, so unsigned CI builds succeed and the app runs without update checks.
Signed auto-updates are not configured in this repository. If you want them, generate
your own key pair (`npx @tauri-apps/cli signer generate`), add a Tauri config overlay
that sets `plugins.updater.pubkey`, `plugins.updater.endpoints` and
`bundle.createUpdaterArtifacts: true`, and pass the private key through the
`TAURI_SIGNING_PRIVATE_KEY` secret when you build. Tauri then writes `latest.json`
and `.sig` files next to the installers for you to publish.

## Linux build dependencies (CI)

`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`,
`patchelf`, `rpm` (for the RPM bundle), plus a Rust toolchain >= 1.77.2.

## Not verified locally

There is no Rust toolchain in the build sandbox, so `cargo check`/`cargo build`
have not been run. The frontend typecheck/build depends on `@quantz/editor`,
which is provided by the shared editor workstream.
