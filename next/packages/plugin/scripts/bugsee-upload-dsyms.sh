#!/bin/sh
# Bugsee: upload the dSYMs of an Xcode build. Run it from a Run Script build phase of the app target (documented in next/docs/ios-dsym-upload.md of the bugsee-capacitor repository).
#
#   BUGSEE_APP_TOKEN   the app token. Unset or empty: the phase does nothing and the build is unaffected.
#
# It calls `bugsee-cli xcode upload-dsyms` (the public @bugsee/cli package). The binary is looked up, in this order:
#   1. the native binary of the @bugsee/cli devDependency (node_modules/@bugsee/cli-darwin-*), which needs no Node.js;
#   2. node_modules/.bin/bugsee-cli of the same devDependency (needs `node` on the build's PATH);
#   3. a `bugsee-cli` on PATH.
# node_modules is searched upwards from the Xcode project folder (SRCROOT), so a hoisted monorepo install is found too.
#
# This script never fails the build: a missing token, a missing CLI or a failed upload is reported as a note or a warning and the
# exit status is 0. The token is read from the environment only; it is never put on a command line or printed.

note() { echo "note: Bugsee: $*"; }
warn() { echo "warning: Bugsee: $*"; }

# Trim the token (a stray newline in a copied value is a common cause of a rejected token); nothing left means "no token".
token=$(printf '%s' "${BUGSEE_APP_TOKEN:-}" | tr -d '[:space:]')
if [ -z "$token" ]; then
  note "BUGSEE_APP_TOKEN is not set; skipping the dSYM upload."
  exit 0
fi

# Only a build that produces dSYMs has anything to upload (a Debug build usually does not).
if [ "${DEBUG_INFORMATION_FORMAT:-}" != "dwarf-with-dsym" ]; then
  note "DEBUG_INFORMATION_FORMAT is '${DEBUG_INFORMATION_FORMAT:-}', not 'dwarf-with-dsym'; there are no dSYMs to upload for this build."
  exit 0
fi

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

cli=$(find_cli)
if [ -z "$cli" ]; then
  warn "bugsee-cli was not found, so the dSYMs were not uploaded. Add @bugsee/cli to devDependencies (npm install --save-dev @bugsee/cli) or put bugsee-cli on PATH."
  exit 0
fi

# The CLI runs with --fail and --no-background: it waits for the upload and reports the outcome in its exit status, which this script turns
# into a warning (--no-fail would hide the outcome and print nothing Xcode shows as a warning). Its `error:` lines are rewritten to
# `warning:` so that Xcode does not count them as build errors.
note "uploading the dSYMs with $cli"
export BUGSEE_APP_TOKEN="$token"
rc=0
output=$("$cli" xcode upload-dsyms --fail --no-background 2>&1) || rc=$?
if [ -n "$output" ]; then
  printf '%s\n' "$output" | sed -e 's/^\([[:space:]]*\)error:/\1warning:/' -e 's/: error:/: warning:/g'
fi
if [ "$rc" -ne 0 ]; then
  warn "the dSYM upload did not complete (bugsee-cli exit status $rc); the build continues. Native crashes of this build may be unsymbolicated."
fi
exit 0
