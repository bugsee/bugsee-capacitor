#!/bin/sh
# Bugsee: upload the dSYMs of an Xcode build. Run it from a Run Script build phase of the app target (documented in next/docs/ios-dsym-upload.md of the bugsee-capacitor repository).
#
#   BUGSEE_APP_TOKEN   the app token. Unset or empty: the phase does nothing and the build is unaffected.
#   BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE   a build setting; YES makes the phase do nothing in an archive (the scheme's post-action uploads there).
#
# It calls `bugsee-cli xcode upload-dsyms` (the public @bugsee/cli package), found as bugsee-find-cli.sh describes.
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

# An archive whose scheme runs `bugsee-cli xcode post-action` uploads the dSYMs there; with this build setting at YES the phase leaves the
# archive to it, so the dSYMs are not sent twice. A build phase sees no ARCHIVE_PATH, so an archive is recognised as ACTION=install into
# Xcode's archive staging folder (INSTALL_ROOT .../ArchiveIntermediates/<scheme>/InstallationBuildProductsLocation). Any other build (Debug,
# `xcodebuild build`, a plain `xcodebuild install` into a DSTROOT of your own) is still handled here; when in doubt the phase uploads.
case "${INSTALL_ROOT:-}" in
  */ArchiveIntermediates/*) staging=1 ;;
  *) staging=0 ;;
esac
if [ "${ACTION:-}" = "install" ] && [ "$staging" = 1 ] && [ "${BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE:-}" = "YES" ]; then
  note "BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE is YES; leaving the dSYM upload of this archive to the scheme's post-action."
  exit 0
fi

# Only a build that produces dSYMs has anything to upload (a Debug build usually does not).
if [ "${DEBUG_INFORMATION_FORMAT:-}" != "dwarf-with-dsym" ]; then
  note "DEBUG_INFORMATION_FORMAT is '${DEBUG_INFORMATION_FORMAT:-}', not 'dwarf-with-dsym'; there are no dSYMs to upload for this build."
  exit 0
fi

# find_cli and the PATH extension (Xcode starts build phases with a minimal PATH) live in a file next to this one.
lib="$(dirname "$0")/bugsee-find-cli.sh"
if [ ! -f "$lib" ]; then
  warn "$lib was not found (the bugsee-capacitor package is incomplete), so the dSYMs were not uploaded."
  exit 0
fi
. "$lib"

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
