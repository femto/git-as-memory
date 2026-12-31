#!/usr/bin/env bash
# Install the git-as-memory CLI (`gam` / `git-as-memory`) and put it on PATH.
#
#   curl -fsSL https://raw.githubusercontent.com/femto/git-as-memory/main/install.sh | bash
#
# Picks the first available installer: uv, pipx, a private Python venv, then npm
# (only when its global prefix is writable without sudo).
# Re-running upgrades in place.
#
# Environment overrides:
#   GAM_INSTALLER=uv|pipx|venv|npm  force one installer
#   GAM_BIN_DIR=<dir>               where the venv installer links commands (default ~/.local/bin)
#   GAM_HOME=<dir>                  where the venv installer puts its venv (default ~/.local/share/git-as-memory)
#   GAM_NO_MODIFY_PATH=1            never edit shell rc files; just print what to add
set -euo pipefail

PKG="git-as-memory"
BIN_DIR="${GAM_BIN_DIR:-$HOME/.local/bin}"
GAM_HOME="${GAM_HOME:-$HOME/.local/share/git-as-memory}"

say() { printf 'git-as-memory: %s\n' "$*"; }
die() { printf 'git-as-memory: error: %s\n' "$*" >&2; exit 1; }
have() { command -v "$1" >/dev/null 2>&1; }

python_ok() {
  have python3 && python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' 2>/dev/null
}

install_uv() {
  uv tool install --upgrade "$PKG"
  BIN_DIR="$(uv tool dir --bin)"
}

install_pipx() {
  pipx install --force "$PKG"
  BIN_DIR="$(pipx environment --value PIPX_BIN_DIR)"
}

install_venv() {
  python3 -m venv "$GAM_HOME/venv"
  "$GAM_HOME/venv/bin/python" -m pip install --quiet --upgrade pip "$PKG"
  mkdir -p "$BIN_DIR"
  for cmd in gam git-as-memory; do
    ln -sf "$GAM_HOME/venv/bin/$cmd" "$BIN_DIR/$cmd"
  done
}

npm_prefix() {
  # `npm prefix -g` redacts UUID-like path segments as ***; the env var npm exports is unredacted.
  npm exec --yes=false -c 'printf %s "$npm_config_prefix"' 2>/dev/null
}

npm_ok() {
  local prefix
  have npm || return 1
  prefix="$(npm_prefix)" || return 1
  [ -n "$prefix" ] || return 1
  # A system-owned prefix (e.g. distro node under /usr) would need sudo; skip it.
  if [ -d "$prefix/lib/node_modules" ]; then
    [ -w "$prefix/lib/node_modules" ]
  else
    [ -w "$prefix" ]
  fi
}

install_npm() {
  npm install -g "$PKG"
  BIN_DIR="$(npm_prefix)/bin"
}

pick_installer() {
  if [ -n "${GAM_INSTALLER:-}" ]; then
    echo "$GAM_INSTALLER"
  elif have uv; then
    echo uv
  elif have pipx; then
    echo pipx
  elif python_ok; then
    echo venv
  elif npm_ok; then
    echo npm
  else
    die "need one of: uv, pipx, python3 (>= 3.9), or npm (with a user-writable global prefix)"
  fi
}

rc_file() {
  case "$(basename "${SHELL:-sh}")" in
    zsh) echo "${ZDOTDIR:-$HOME}/.zshrc" ;;
    bash)
      if [ "$(uname -s)" = Darwin ]; then echo "$HOME/.bash_profile"; else echo "$HOME/.bashrc"; fi ;;
    fish) echo "${XDG_CONFIG_HOME:-$HOME/.config}/fish/config.fish" ;;
    *) echo "$HOME/.profile" ;;
  esac
}

ensure_on_path() {
  case ":$PATH:" in
    *":$BIN_DIR:"*) return 0 ;;
  esac

  local rc line
  rc="$(rc_file)"
  if [ "${rc##*.}" = fish ]; then
    line="fish_add_path \"$BIN_DIR\""
  else
    line="export PATH=\"$BIN_DIR:\$PATH\""
  fi

  if [ "${GAM_NO_MODIFY_PATH:-}" = 1 ]; then
    say "$BIN_DIR is not on PATH. Add this to $rc:"
    say "  $line"
    return 0
  fi

  mkdir -p "$(dirname "$rc")"
  if ! grep -qsF "$line" "$rc"; then
    printf '\n# Added by git-as-memory installer\n%s\n' "$line" >> "$rc"
    say "added $BIN_DIR to PATH in $rc"
  fi
  say "open a new shell, or run: $line"
}

main() {
  have git || die "git is required but was not found on PATH"

  local installer
  installer="$(pick_installer)"
  case "$installer" in
    uv | pipx | venv | npm) ;;
    *) die "unknown GAM_INSTALLER '$installer' (use uv, pipx, venv, or npm)" ;;
  esac

  say "installing with $installer"
  "install_$installer"
  [ -x "$BIN_DIR/gam" ] || die "install finished but $BIN_DIR/gam was not found"

  ensure_on_path
  say "installed: $BIN_DIR/gam"
}

main "$@"
