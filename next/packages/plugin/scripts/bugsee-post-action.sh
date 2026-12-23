#!/bin/sh
# Bugsee: register an Xcode archive. Run it from the Archive post-action of the app's scheme (documented in next/docs/ios-build-registration.md
# of the bugsee-capacitor repository).
#
#   BUGSEE_APP_TOKEN   the app token. Unset or empty: the post-action does nothing and the archive is unaffected.
#   BUGSEE_*           the CLI's own switches (`bugsee-cli xcode post-action --help`), for example BUGSEE_BUILD_INFO_ENABLED=0 to switch it off.
#
# It calls `bugsee-cli xcode post-action --force-foreground` (the public @bugsee/cli package), found as bugsee-find-cli.sh describes. The CLI
# itself decides whether the archive is registered (an Archive of a Release configuration, by default), registers it with its VCS, machine
# and Xcode version, collects the dependency graph and uploads the dSYMs. It runs in the foreground so that the result is in the archive log
# (the CLI's default is a detached process that logs to a file) and so that nothing is still running when a CI job ends.
#
# xcodebuild does not print the output of a scheme post-action, so the script also writes its notes, the CLI's output and its warnings to
# $PROJECT_TEMP_DIR/bugsee-post-action.log (the system temporary folder when Xcode does not set it).
#
# This script never fails the archive: a missing token, a missing CLI or a failed registration is reported as a note or a warning and the
# exit status is 0. The token is read from the environment only; it is never put on a command line or printed.

log="${PROJECT_TEMP_DIR:-${TMPDIR:-/tmp}}/bugsee-post-action.log"
# Prints a line and appends it to the log file (an unwritable folder is not a reason to fail).
say() { printf '%s\n' "$1"; printf '%s\n' "$1" >> "$log" 2>/dev/null || true; }
note() { say "note: Bugsee: $*"; }
warn() { say "warning: Bugsee: $*"; }

# A fresh log for every run. `true` rather than `:`: a failed redirection on a special built-in ends a POSIX shell such as dash.
true > "$log" 2>/dev/null || true
token=$(printf '%s' "${BUGSEE_APP_TOKEN:-}" | tr -d '[:space:]')
if [ -z "$token" ]; then
  note "BUGSEE_APP_TOKEN is not set; skipping the build registration and the dSYM upload."
  exit 0
fi

lib="$(dirname "$0")/bugsee-find-cli.sh"
if [ ! -f "$lib" ]; then
  warn "$lib was not found (the bugsee-capacitor package is incomplete), so the build was not registered."
  exit 0
fi
. "$lib"

cli=$(find_cli)
if [ -z "$cli" ]; then
  warn "bugsee-cli was not found, so the build was not registered. Add @bugsee/cli to devDependencies (npm install --save-dev @bugsee/cli) or put bugsee-cli on PATH."
  exit 0
fi

# The CLI's `error:` lines are rewritten to `warning:`, like the dSYM phase does, so that Xcode does not count them as build errors.
note "registering the build with $cli"
export BUGSEE_APP_TOKEN="$token"
rc=0
output=$("$cli" xcode post-action --force-foreground 2>&1) || rc=$?
if [ -n "$output" ]; then
  printf '%s\n' "$output" | sed -e 's/^\([[:space:]]*\)error:/\1warning:/' -e 's/: error:/: warning:/g' | while IFS= read -r line; do say "$line"; done
fi
# The CLI exits 0 when the network is down and ends the run with a one-line JSON summary (build_registered, dsym_uploaded, ...); a false in it is
# a warning too. A run the CLI gates out (a Debug configuration, for example) prints no summary and gets no warning.
case "$output" in
  *'"build_registered":false'*) warn "the build was not registered (see the CLI's output above)." ;;
esac
case "$output" in
  *'"dsym_uploaded":false'*) warn "the dSYMs were not uploaded (see the CLI's output above). Native crashes of this build may be unsymbolicated." ;;
esac
if [ "$rc" -ne 0 ]; then
  warn "the build registration did not complete (bugsee-cli exit status $rc); the archive is unaffected."
fi
exit 0
