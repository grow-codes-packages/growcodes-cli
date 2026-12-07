#!/bin/sh
# Grow Codes CLI installer for Linux and macOS.
#
#   curl -fsSL https://downloads.grow.codes/cli/install.sh | sh
#
# Downloads the npm package tarball of a release, verifies its SHA-256 against
# the release's SHA256SUMS, installs it with npm into a user prefix (no sudo)
# and links `growcodes` into ~/.local/bin.
#
# Release layout (written by the release workflow of
# https://github.com/grow-codes-packages/growcodes-cli):
#   $BASE/latest.txt                       the latest version, e.g. 0.1.0
#   $BASE/<version>/grow-codes-cli-<version>.tgz
#   $BASE/<version>/SHA256SUMS
# When downloads.grow.codes cannot be reached, the same files are taken from
# the GitHub release v<version> instead (only with the default host). The
# checksum is always verified; a mismatch never falls back.
#
# Environment:
#   GROWCODES_VERSION        version to install (default: latest)
#   GROWCODES_DOWNLOAD_BASE  release host (default: https://downloads.grow.codes/cli)
#   GROWCODES_PREFIX         install prefix (default: ~/.growcodes)
#   GROWCODES_BIN_DIR        where to link the binary (default: ~/.local/bin)
#   GROWCODES_NO_FALLBACK    set to 1 to never use GitHub Releases
set -eu

DEFAULT_BASE="https://downloads.grow.codes/cli"
GITHUB_RELEASES="https://github.com/grow-codes-packages/growcodes-cli/releases"
BASE="${GROWCODES_DOWNLOAD_BASE:-$DEFAULT_BASE}"
FALLBACK=0
if [ "$BASE" = "$DEFAULT_BASE" ] && [ "${GROWCODES_NO_FALLBACK:-0}" != "1" ]; then
  FALLBACK=1
fi
PREFIX="${GROWCODES_PREFIX:-$HOME/.growcodes}"
BIN_DIR="${GROWCODES_BIN_DIR:-$HOME/.local/bin}"

say() { printf '%s\n' "growcodes-install: $*" >&2; }
fail() { say "error: $*"; exit 1; }

fetch() {
  # fetch <url> <dest>
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL --proto '=https,file' --proto-redir '=https' --tlsv1.2 --retry 2 -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    fail "curl or wget is required"
  fi
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  elif command -v openssl >/dev/null 2>&1; then
    openssl dgst -sha256 "$1" | awk '{print $NF}'
  else
    fail "sha256sum, shasum or openssl is required to verify the download"
  fi
}

command -v node >/dev/null 2>&1 || fail "Node.js 22 or newer is required (https://nodejs.org)"
command -v npm >/dev/null 2>&1 || fail "npm is required"
NODE_MAJOR=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR" -ge 22 ] 2>/dev/null || fail "Node.js 22 or newer is required (found $(node --version))"

TMP=$(mktemp -d 2>/dev/null || mktemp -d -t growcodes)
trap 'rm -rf "$TMP"' EXIT INT TERM

# release_url <source> <file>: URL of a release file (source: base | github).
release_url() {
  if [ "$1" = github ]; then
    printf '%s/download/v%s/%s' "$GITHUB_RELEASES" "$VERSION" "$2"
  else
    printf '%s/%s/%s' "$BASE" "$VERSION" "$2"
  fi
}

SOURCE=base
VERSION="${GROWCODES_VERSION:-}"
if [ -z "$VERSION" ]; then
  if fetch "$BASE/latest.txt" "$TMP/latest.txt" 2>/dev/null; then
    :
  elif [ "$FALLBACK" = 1 ] && fetch "$GITHUB_RELEASES/latest/download/latest.txt" "$TMP/latest.txt" 2>/dev/null; then
    say "$BASE is not reachable; using GitHub Releases"
    SOURCE=github
  else
    fail "no growcodes release is published at $BASE yet (could not read $BASE/latest.txt); try again later or set GROWCODES_VERSION"
  fi
  VERSION=$(tr -d ' \r\n' < "$TMP/latest.txt")
fi
VERSION=${VERSION#v}
printf '%s' "$VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || fail "invalid version '$VERSION'"

FILE="grow-codes-cli-$VERSION.tgz"
say "downloading growcodes $VERSION"
if ! { fetch "$(release_url "$SOURCE" "$FILE")" "$TMP/$FILE" && fetch "$(release_url "$SOURCE" SHA256SUMS)" "$TMP/SHA256SUMS"; }; then
  if [ "$SOURCE" = base ] && [ "$FALLBACK" = 1 ]; then
    say "download from $BASE failed; trying GitHub Releases"
    SOURCE=github
    fetch "$(release_url github "$FILE")" "$TMP/$FILE" || fail "download failed: $(release_url github "$FILE")"
    fetch "$(release_url github SHA256SUMS)" "$TMP/SHA256SUMS" || fail "download failed: $(release_url github SHA256SUMS)"
  else
    fail "download failed: $(release_url "$SOURCE" "$FILE")"
  fi
fi

EXPECTED=$(awk -v f="$FILE" '$2 == f || $2 == "*"f {print $1}' "$TMP/SHA256SUMS")
[ -n "$EXPECTED" ] || fail "$FILE is not listed in SHA256SUMS"
ACTUAL=$(sha256_of "$TMP/$FILE")
[ "$EXPECTED" = "$ACTUAL" ] || fail "checksum mismatch for $FILE (expected $EXPECTED, got $ACTUAL)"
say "checksum verified"

mkdir -p "$PREFIX" "$BIN_DIR"
npm install --global --prefix "$PREFIX" --ignore-scripts --no-audit --no-fund --loglevel=error "$TMP/$FILE" >&2 \
  || fail "npm install failed"
ln -sf "$PREFIX/bin/growcodes" "$BIN_DIR/growcodes"

"$BIN_DIR/growcodes" --version >/dev/null || fail "installed binary does not run"
say "installed growcodes $VERSION to $BIN_DIR/growcodes"
case ":$PATH:" in
  *":$BIN_DIR:"*) ;;
  *) say "add $BIN_DIR to your PATH, e.g.: echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/.profile" ;;
esac
say "next: growcodes setup (connects Claude, Codex or Antigravity; add --dry-run to preview)"
