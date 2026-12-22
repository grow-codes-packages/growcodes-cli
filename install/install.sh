#!/bin/sh
# Grow Codes CLI installer for Linux and macOS.
#
#   curl -fsSL https://downloads.grow.codes/cli/install.sh | sh
#
# Install and connect an AI app in one line (claude, codex, antigravity,
# opencode, copilot, windsurf, pi, kilo, cline, roo or auto = every app found
# on this computer):
#
#   curl -fsSL https://downloads.grow.codes/cli/install.sh | GROWCODES_SETUP=claude GROWCODES_MCP_URL=https://mcp.grc1.dev/mcp GROWCODES_API_URL=https://api.grc1.dev sh
#
# Downloads the npm package tarball of a release, verifies its SHA-256 against
# the release's SHA256SUMS, installs it with npm into a user prefix (no sudo)
# and links `growcodes` into ~/.local/bin.
#
# Node.js 22 or newer is used when it is installed. Otherwise the official
# Node.js 22 LTS build for this computer is downloaded from nodejs.org, checked
# against its SHASUMS256.txt and unpacked into <prefix>/node, only for
# growcodes (nothing else on the system changes); the `growcodes` command then
# runs with that Node.js, so it does not need to be on PATH.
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
#   GROWCODES_SETUP          after installing, run `growcodes setup --client <value> --yes`;
#                            one of claude, codex, antigravity, opencode, copilot, windsurf,
#                            pi, kilo, cline, roo, auto (default: not run)
#   GROWCODES_API_URL        Grow API URL used by setup (default: the CLI's default)
#   GROWCODES_MCP_URL        Grow MCP URL used by setup (default: the CLI's default)
#   GROWCODES_VERSION        version to install (default: latest)
#   GROWCODES_DOWNLOAD_BASE  release host (default: https://downloads.grow.codes/cli)
#   GROWCODES_PREFIX         install prefix (default: ~/.growcodes)
#   GROWCODES_BIN_DIR        where to put the `growcodes` command (default: ~/.local/bin)
#   GROWCODES_NO_FALLBACK    set to 1 to never use GitHub Releases
#   GROWCODES_NODE_DIST      where to get Node.js when it is missing or older than 22
#                            (default: https://nodejs.org/dist/latest-v22.x)
set -eu

# Everything runs from main (called on the last line) so that a partly
# downloaded script never runs and commands cannot read the rest of the
# script from stdin when it is piped into sh.

DEFAULT_BASE="https://downloads.grow.codes/cli"
GITHUB_RELEASES="https://github.com/grow-codes-packages/growcodes-cli/releases"
DEFAULT_NODE_DIST="https://nodejs.org/dist/latest-v22.x"

say() { printf '%s\n' "growcodes-install: $*" >&2; }
fail() {
  say "error: $*"
  exit 1
}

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

# shell_quote <string>: the string in single quotes, safe for a sh script.
shell_quote() {
  printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

# node_major <node binary>: major version, empty when it does not run.
node_major() {
  "$1" -p 'process.versions.node.split(".")[0]' </dev/null 2>/dev/null || true
}

# release_url <source> <file>: URL of a release file (source: base | github).
release_url() {
  if [ "$1" = github ]; then
    printf '%s/download/v%s/%s' "$GITHUB_RELEASES" "$VERSION" "$2"
  else
    printf '%s/%s/%s' "$BASE" "$VERSION" "$2"
  fi
}

# node_platform: os-arch name used by nodejs.org (e.g. linux-x64, darwin-arm64).
node_platform() {
  case "$(uname -s)" in
    Linux) os=linux ;;
    Darwin) os=darwin ;;
    *) fail "this installer supports Linux and macOS; on Windows use install.ps1" ;;
  esac
  case "$(uname -m)" in
    x86_64 | amd64) arch=x64 ;;
    aarch64 | arm64) arch=arm64 ;;
    *) fail "no Node.js build for $(uname -m); install Node.js 22 or newer yourself (https://nodejs.org) and run this again" ;;
  esac
  # An x64 shell on Apple silicon (Rosetta) still gets the native build.
  if [ "$os" = darwin ] && [ "$arch" = x64 ] \
    && [ "$(sysctl -n sysctl.proc_translated 2>/dev/null || echo 0)" = 1 ]; then
    arch=arm64
  fi
  printf '%s-%s' "$os" "$arch"
}

# install_private_node: sets NODE_HOME to <prefix>/node with Node.js 22.
install_private_node() {
  NODE_DIST="${GROWCODES_NODE_DIST:-$DEFAULT_NODE_DIST}"
  NODE_DIST=${NODE_DIST%/}
  NODE_HOME="$PREFIX/node"
  platform=$(node_platform)
  if [ "$platform" != "${platform#linux-}" ] && command -v xz >/dev/null 2>&1; then
    ext=tar.xz
  else
    ext=tar.gz
  fi

  if ! fetch "$NODE_DIST/SHASUMS256.txt" "$TMP/SHASUMS256.txt"; then
    if [ "$(node_major "$NODE_HOME/bin/node")" -ge 22 ] 2>/dev/null; then
      say "could not reach $NODE_DIST; using the Node.js already in $NODE_HOME"
      return 0
    fi
    fail "could not download $NODE_DIST/SHASUMS256.txt; install Node.js 22 or newer yourself (https://nodejs.org) and run this again"
  fi
  node_file=$(awk -v re="^node-v22[.][0-9]+[.][0-9]+-${platform}[.]${ext}\$" '$2 ~ re {print $2; exit}' "$TMP/SHASUMS256.txt")
  [ -n "$node_file" ] || fail "no Node.js 22 build for $platform ($ext) is listed in $NODE_DIST/SHASUMS256.txt"
  node_version=$(printf '%s' "$node_file" | sed 's/^node-\(v[0-9.]*\)-.*/\1/')

  if [ -x "$NODE_HOME/bin/node" ] \
    && [ "$("$NODE_HOME/bin/node" --version </dev/null 2>/dev/null || true)" = "$node_version" ]; then
    say "using Node.js $node_version in $NODE_HOME"
    return 0
  fi

  say "Node.js 22 or newer was not found; downloading Node.js $node_version for growcodes only (into $NODE_HOME)"
  fetch "$NODE_DIST/$node_file" "$TMP/$node_file" || fail "download failed: $NODE_DIST/$node_file"
  node_expected=$(awk -v f="$node_file" '$2 == f || $2 == "*"f {print $1; exit}' "$TMP/SHASUMS256.txt")
  node_actual=$(sha256_of "$TMP/$node_file")
  if [ -z "$node_expected" ] || [ "$node_expected" != "$node_actual" ]; then
    fail "checksum mismatch for $node_file (expected $node_expected, got $node_actual)"
  fi
  say "Node.js checksum verified"

  stage="$PREFIX/.node-new"
  rm -rf "$stage" "$PREFIX/.node-old"
  mkdir -p "$stage"
  if [ "$ext" = tar.xz ]; then
    tar -xJf "$TMP/$node_file" -C "$stage" </dev/null || fail "could not unpack $node_file"
  else
    tar -xzf "$TMP/$node_file" -C "$stage" </dev/null || fail "could not unpack $node_file"
  fi
  unpacked="$stage/${node_file%."$ext"}"
  [ -x "$unpacked/bin/node" ] || fail "$node_file does not contain bin/node"
  [ "$(node_major "$unpacked/bin/node")" -ge 22 ] 2>/dev/null \
    || fail "the downloaded Node.js does not run on this computer; install Node.js 22 or newer yourself (https://nodejs.org) and run this again"
  if [ -e "$NODE_HOME" ]; then mv "$NODE_HOME" "$PREFIX/.node-old"; fi
  mv "$unpacked" "$NODE_HOME"
  rm -rf "$stage" "$PREFIX/.node-old"
}

main() {
  BASE="${GROWCODES_DOWNLOAD_BASE:-$DEFAULT_BASE}"
  FALLBACK=0
  if [ "$BASE" = "$DEFAULT_BASE" ] && [ "${GROWCODES_NO_FALLBACK:-0}" != "1" ]; then
    FALLBACK=1
  fi
  PREFIX="${GROWCODES_PREFIX:-$HOME/.growcodes}"
  BIN_DIR="${GROWCODES_BIN_DIR:-$HOME/.local/bin}"

  SETUP=$(printf '%s' "${GROWCODES_SETUP:-}" | tr '[:upper:]' '[:lower:]' | tr -d ' \r\n')
  case "$SETUP" in
    '' | claude | codex | antigravity | opencode | copilot | windsurf | pi | kilo | cline | roo | auto) ;;
    *) fail "GROWCODES_SETUP must be claude, codex, antigravity, opencode, copilot, windsurf, pi, kilo, cline, roo or auto (got '${GROWCODES_SETUP:-}')" ;;
  esac

  TMP=$(mktemp -d 2>/dev/null || mktemp -d -t growcodes)
  trap 'rm -rf "$TMP"' EXIT
  trap 'exit 130' INT TERM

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
    VERSION=$(tr -d ' \r\n' <"$TMP/latest.txt")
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

  # Node.js: the one on PATH when it is 22 or newer (with npm), else a private one.
  NODE_HOME=
  if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1 \
    && [ "$(node_major node)" -ge 22 ] 2>/dev/null; then
    NPM="npm"
  else
    if command -v node >/dev/null 2>&1; then
      say "Node.js $(node --version </dev/null 2>/dev/null || echo '?') is too old or has no npm (growcodes needs 22 or newer)"
    fi
    install_private_node
    NPM="$NODE_HOME/bin/npm"
    PATH="$NODE_HOME/bin:$PATH"
    export PATH
  fi

  "$NPM" install --global --prefix "$PREFIX" --ignore-scripts --no-audit --no-fund --no-update-notifier --loglevel=error "$TMP/$FILE" </dev/null >&2 \
    || fail "npm install failed"

  if [ -n "$NODE_HOME" ]; then
    # A small launcher that runs the CLI with the private Node.js.
    launcher_tmp="$BIN_DIR/.growcodes.$$"
    {
      printf '#!/bin/sh\n'
      printf '# Grow Codes CLI launcher written by install.sh: runs growcodes with its own Node.js.\n'
      printf 'exec %s %s "$@"\n' "$(shell_quote "$NODE_HOME/bin/node")" \
        "$(shell_quote "$PREFIX/lib/node_modules/@grow-codes/cli/bin/growcodes.js")"
    } >"$launcher_tmp"
    chmod 755 "$launcher_tmp"
    mv -f "$launcher_tmp" "$BIN_DIR/growcodes"
  else
    ln -sf "$PREFIX/bin/growcodes" "$BIN_DIR/growcodes"
  fi

  "$BIN_DIR/growcodes" --version </dev/null >/dev/null || fail "installed binary does not run"
  say "installed growcodes $VERSION to $BIN_DIR/growcodes"
  ON_PATH=1
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *)
      ON_PATH=0
      say "add $BIN_DIR to your PATH, e.g.: echo 'export PATH=\"$BIN_DIR:\$PATH\"' >> ~/.profile"
      ;;
  esac

  if [ -n "$SETUP" ]; then
    say "connecting $SETUP: growcodes setup --client $SETUP --yes"
    "$BIN_DIR/growcodes" setup --client "$SETUP" --yes </dev/null \
      || fail "growcodes setup --client $SETUP failed (see the messages above); fix it and run: $BIN_DIR/growcodes setup --client $SETUP"
    say "done"
  elif [ "$ON_PATH" = 1 ]; then
    printf '%s\n' "Next: growcodes setup   (connects your installed AI apps; add --dry-run to preview)" >&2
  else
    printf '%s\n' "Next: growcodes setup   (until $BIN_DIR is on your PATH: $BIN_DIR/growcodes setup)" >&2
  fi
}

main "$@"
