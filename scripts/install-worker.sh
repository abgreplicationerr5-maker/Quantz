#!/usr/bin/env bash
# Install the Quantz worker (quantz-worker) from GitHub Releases on Linux or macOS.
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/abgreplicationerr5-maker/Quantz/main/scripts/install-worker.sh | bash
#   ./scripts/install-worker.sh [--version v0.1.0] [--install-dir DIR]
#
# Environment overrides:
#   QUANTZ_WORKER_VERSION   release tag (default: latest)
#   QUANTZ_INSTALL_DIR      destination directory (default: /usr/local/bin when writable,
#                           otherwise ~/.local/bin; sudo is used only when the current user
#                           cannot write /usr/local/bin and passwordless sudo is available)
#
# The script downloads the binary for this OS/architecture, verifies its SHA-256 against
# quantz-worker_SHA256SUMS.txt from the same release when that file is published, then
# atomically installs it as `quantz-worker`. Nothing is written to the destination until
# the download and verification succeed. Windows users should run install-worker.ps1.

set -euo pipefail

REPO="abgreplicationerr5-maker/Quantz"
BIN_NAME="quantz-worker"
CHECKSUMS_NAME="quantz-worker_SHA256SUMS.txt"
GITHUB_API="https://api.github.com/repos/${REPO}/releases"

VERSION="${QUANTZ_WORKER_VERSION:-latest}"
INSTALL_DIR="${QUANTZ_INSTALL_DIR:-}"
SUDO=""

usage() {
  cat <<'EOF'
Install the Quantz worker (quantz-worker) from GitHub Releases.

Usage:
  install-worker.sh [options]

Options:
  --version TAG       Install a specific release tag (for example v0.1.0 or 0.1.0).
                      Default: the latest published release.
  --install-dir DIR   Install into DIR instead of /usr/local/bin or ~/.local/bin.
  -h, --help          Show this help and exit.

Environment:
  QUANTZ_WORKER_VERSION   Same as --version.
  QUANTZ_INSTALL_DIR      Same as --install-dir.

Supported platforms:
  Linux x86_64 / aarch64, macOS x86_64 / arm64 (Apple Silicon).
  Release assets: quantz-worker-linux-amd64, quantz-worker-linux-arm64,
  quantz-worker-darwin-amd64, quantz-worker-darwin-arm64.

After installing:
  quantz-worker serve --listen 127.0.0.1:8790 --workspace .   # local direct worker
  quantz-worker enroll --api https://your-quantz-api --code CODE --name "My machine"
  quantz-worker connect --workspace .                          # connect through the relay
EOF
}

log() { printf '%s\n' "$*" >&2; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --version)
      [ $# -ge 2 ] || fail "--version needs a value (for example --version v0.1.0)"
      VERSION="$2"
      shift 2
      ;;
    --version=*)
      VERSION="${1#--version=}"
      shift
      ;;
    --install-dir)
      [ $# -ge 2 ] || fail "--install-dir needs a directory"
      INSTALL_DIR="$2"
      shift 2
      ;;
    --install-dir=*)
      INSTALL_DIR="${1#--install-dir=}"
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      fail "unknown option: $1"
      ;;
  esac
done

command -v curl >/dev/null 2>&1 || fail "curl is required"
command -v uname >/dev/null 2>&1 || fail "uname is required"

# ---------------------------------------------------------------------------
# Platform detection
# ---------------------------------------------------------------------------
raw_os="$(uname -s)"
case "$raw_os" in
  Linux) os="linux" ;;
  Darwin) os="darwin" ;;
  MINGW*|MSYS*|CYGWIN*|Windows_NT)
    fail "this script is for Linux and macOS. On Windows run scripts/install-worker.ps1 in PowerShell."
    ;;
  *) fail "unsupported operating system: ${raw_os} (supported: Linux, macOS)" ;;
esac

raw_arch="$(uname -m)"
case "$raw_arch" in
  x86_64|amd64|x64) arch="amd64" ;;
  aarch64|arm64|armv8*) arch="arm64" ;;
  *) fail "unsupported CPU architecture: ${raw_arch} (supported: x86_64/amd64, aarch64/arm64)" ;;
esac

ASSET="${BIN_NAME}-${os}-${arch}"

# ---------------------------------------------------------------------------
# Resolve the release tag
# ---------------------------------------------------------------------------
if [ "$VERSION" = "latest" ] || [ -z "$VERSION" ]; then
  log "Resolving the latest Quantz worker release..."
  latest_json="$(curl -fsSL --retry 3 --retry-delay 2 -H 'Accept: application/vnd.github+json' -H 'User-Agent: quantz-install-worker' "${GITHUB_API}/latest")" \
    || fail "could not query ${GITHUB_API}/latest (check your network connection, or pass --version v0.1.0)"
  TAG="$(printf '%s\n' "$latest_json" | sed -n 's/.*"tag_name"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' | head -n 1)"
  [ -n "$TAG" ] || fail "could not read tag_name from the GitHub release response. Pass --version v0.1.0 explicitly."
else
  case "$VERSION" in
    v*) TAG="$VERSION" ;;
    [0-9]*) TAG="v${VERSION}" ;;
    *) fail "invalid version '${VERSION}'. Use a release tag such as v0.1.0." ;;
  esac
fi

DOWNLOAD_BASE="https://github.com/${REPO}/releases/download/${TAG}"
BIN_URL="${DOWNLOAD_BASE}/${ASSET}"
SUMS_URL="${DOWNLOAD_BASE}/${CHECKSUMS_NAME}"

# ---------------------------------------------------------------------------
# Download into a temporary directory; nothing touches the install dir yet
# ---------------------------------------------------------------------------
TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/quantz-worker-install.XXXXXX")"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT HUP INT TERM

log "Downloading ${ASSET} (${TAG})..."
if ! curl -fsSL --retry 3 --retry-delay 2 -H 'User-Agent: quantz-install-worker' -o "${TMP_DIR}/${ASSET}" "$BIN_URL"; then
  fail "could not download ${BIN_URL}. Check that release ${TAG} exists and publishes ${ASSET}."
fi

# ---------------------------------------------------------------------------
# Checksum verification (when the release publishes the checksums file)
# ---------------------------------------------------------------------------
SUMS_FILE="${TMP_DIR}/${CHECKSUMS_NAME}"
if curl -fsSL --retry 2 --retry-delay 1 -H 'User-Agent: quantz-install-worker' -o "$SUMS_FILE" "$SUMS_URL" 2>/dev/null; then
  expected="$(awk -v asset="$ASSET" '$NF == asset || $NF == ("*" asset) { print $1; exit }' "$SUMS_FILE" | tr 'A-F' 'a-f')"
  if [ -z "$expected" ]; then
    log "warning: ${CHECKSUMS_NAME} has no entry for ${ASSET}; skipping checksum verification"
  else
    if command -v sha256sum >/dev/null 2>&1; then
      actual="$(sha256sum "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
    elif command -v shasum >/dev/null 2>&1; then
      actual="$(shasum -a 256 "${TMP_DIR}/${ASSET}" | awk '{ print $1 }')"
    else
      fail "no SHA-256 tool found (need sha256sum or shasum). Install one, or download the binary manually."
    fi
    if [ "$actual" != "$expected" ]; then
      fail "SHA-256 mismatch for ${ASSET}: expected ${expected}, got ${actual}. Aborting without installing."
    fi
    log "SHA-256 verified (${actual})."
  fi
else
  log "warning: ${CHECKSUMS_NAME} not available for ${TAG}; skipping checksum verification"
fi

# ---------------------------------------------------------------------------
# Choose destination and install
# ---------------------------------------------------------------------------
need_sudo=0
if [ -n "$INSTALL_DIR" ]; then
  DEST_DIR="$INSTALL_DIR"
  if ! mkdir -p "$DEST_DIR" 2>/dev/null; then
    if command -v sudo >/dev/null 2>&1; then
      sudo mkdir -p "$DEST_DIR" || fail "cannot create ${DEST_DIR}"
      need_sudo=1
    else
      fail "cannot create ${DEST_DIR} (permission denied and sudo is not available)"
    fi
  elif [ ! -w "$DEST_DIR" ]; then
    if command -v sudo >/dev/null 2>&1; then
      need_sudo=1
    else
      fail "${DEST_DIR} is not writable and sudo is not available"
    fi
  fi
elif [ "$(id -u)" = "0" ]; then
  DEST_DIR="/usr/local/bin"
elif [ -d /usr/local/bin ] && [ -w /usr/local/bin ]; then
  DEST_DIR="/usr/local/bin"
elif command -v sudo >/dev/null 2>&1 && sudo -n true >/dev/null 2>&1; then
  DEST_DIR="/usr/local/bin"
  need_sudo=1
else
  DEST_DIR="${HOME}/.local/bin"
  mkdir -p "$DEST_DIR" || fail "cannot create ${DEST_DIR}"
fi

if [ "$need_sudo" -eq 1 ]; then
  sudo install -m 0755 "${TMP_DIR}/${ASSET}" "${DEST_DIR}/${BIN_NAME}" \
    || fail "failed to install into ${DEST_DIR}"
else
  install -m 0755 "${TMP_DIR}/${ASSET}" "${DEST_DIR}/${BIN_NAME}" \
    || fail "failed to install into ${DEST_DIR} (the existing file may be in use)"
fi

INSTALLED="${DEST_DIR}/${BIN_NAME}"
log "Installed ${INSTALLED}"
if [ -x "$INSTALLED" ]; then
  "$INSTALLED" version >&2 || true
fi

case ":${PATH}:" in
  *":${DEST_DIR}:"*) ;;
  *)
    log ""
    log "Note: ${DEST_DIR} is not on your PATH. Add it with:"
    log "  export PATH=\"${DEST_DIR}:\$PATH\""
    ;;
esac

cat >&2 <<EOF

Next steps:
  quantz-worker serve --listen 127.0.0.1:8790 --workspace .   # start a local worker, then connect from the editor
  quantz-worker enroll --api https://your-quantz-api --code CODE --name "My machine"
  quantz-worker connect --workspace .                          # run a worker for your self-hosted server
  quantz-worker doctor                                         # check tools and hardware
Docs: https://github.com/${REPO}#readme
EOF
