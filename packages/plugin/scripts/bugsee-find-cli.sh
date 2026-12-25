#!/bin/sh
# Shared by bugsee-upload-dsyms.sh and bugsee-post-action.sh (sourced, never run on its own): finds the Bugsee CLI. It defines find_cli,
# which prints the path of the CLI to run (nothing when there is none), and extends PATH. The binary is looked up, in this order:
#   1. the native binary of the @bugsee/cli devDependency (node_modules/@bugsee/cli-darwin-*), which needs no Node.js;
#   2. node_modules/.bin/bugsee-cli of the same devDependency (needs `node` on the build's PATH);
#   3. a `bugsee-cli` on PATH.
# node_modules is searched upwards from the Xcode project folder (SRCROOT), so a hoisted monorepo install is found too.

# Xcode starts build phases with a minimal PATH; a Node.js or CLI installed with Homebrew is usually not on it. The directories added
# can be replaced (an empty value adds none) with BUGSEE_DSYM_EXTRA_PATH; the tests use it to stay independent of the machine.
extra_path="${BUGSEE_DSYM_EXTRA_PATH-/opt/homebrew/bin:/usr/local/bin}"
if [ -n "$extra_path" ]; then PATH="$PATH:$extra_path"; fi

# Prints the first existing executable <dir>/node_modules/<relative path>, searching from the project folder upwards.
find_in_node_modules() {
  dir="${SRCROOT:-$PWD}"
  while :; do
    if [ -x "$dir/node_modules/$1" ]; then printf '%s' "$dir/node_modules/$1"; return 0; fi
    parent=$(dirname "$dir")
    [ "$parent" = "$dir" ] && return 1
    dir="$parent"
  done
}

# The order is global, not per folder: a native binary anywhere above the project wins over a Node wrapper nearer to it.
find_cli() {
  for arch in arm64 x64; do
    found=$(find_in_node_modules "@bugsee/cli-darwin-$arch/bin/bugsee-cli") && { printf '%s' "$found"; return 0; }
  done
  if command -v node >/dev/null 2>&1; then
    found=$(find_in_node_modules ".bin/bugsee-cli") && { printf '%s' "$found"; return 0; }
  fi
  command -v bugsee-cli 2>/dev/null
}
