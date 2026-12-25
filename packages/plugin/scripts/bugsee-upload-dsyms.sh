#!/bin/sh
# Bugsee: upload the dSYMs of an Xcode build. Run it from a Run Script build phase of the app target (documented in docs/ios-dsym-upload.md of the bugsee/bugsee-capacitor repository).
#
#   BUGSEE_APP_TOKEN   the app token. Unset, empty or the template placeholder token (00000000-0000-4000-8000-000000000000): nothing is uploaded and the build is unaffected (the phase only removes a token fingerprint an earlier build left in the app's Info.plist).
#   BUGSEE_SKIP_DSYM_PHASE_ON_ARCHIVE   a build setting; YES makes the phase upload nothing in an archive (the scheme's post-action uploads there); the fingerprint is still recorded.
#   BUGSEE_NO_TOKEN_CHECK   any value: do not record the token fingerprint (below).
#
# Before anything else it keeps one entry of the built app's Info.plist in step with the token: `BugseeBuildTokenFingerprint`, the first 16
# hex characters of the SHA-256 of the token, written when the build has a token and produces dSYMs, removed otherwise (a stale entry would
# survive an incremental build). The app compares it with the token it launches with and warns on a difference. The token itself is never
# written. A failure here is a warning and never fails the build.
#
# It calls `bugsee-cli xcode upload-dsyms` (the public @bugsee/cli package), found as bugsee-find-cli.sh describes.
#
# This script never fails the build: a missing token, a missing CLI or a failed upload is reported as a note or a warning and the
# exit status is 0. The token is read from the environment only; it is never put on a command line or printed.

note() { echo "note: Bugsee: $*"; }
warn() { echo "warning: Bugsee: $*"; }

# Trim the token (a stray newline in a copied value is a common cause of a rejected token); nothing left means "no token".
token=$(printf '%s' "${BUGSEE_APP_TOKEN:-}" | tr -d '[:space:]')
# The template placeholder token counts as no token (an upload with it can never succeed, and a fingerprint of it would make the app warn once it runs with the real token).
[ "$token" = "00000000-0000-4000-8000-000000000000" ] && token=""

# A48: keep the Info.plist entry in step with the token. `fp` is empty when nothing is to be recorded.
fp=""
if [ -n "$token" ] && [ "${DEBUG_INFORMATION_FORMAT:-}" = "dwarf-with-dsym" ] && [ -z "${BUGSEE_NO_TOKEN_CHECK+x}" ]; then
  fp=$(printf '%s' "$token" | shasum -a 256 2>/dev/null | cut -c1-16)
  case "$fp" in
    *[!0-9a-f]* | "") fp=$(printf '%s' "$token" | openssl dgst -sha256 2>/dev/null | awk '{print $NF}' | cut -c1-16) ;;
  esac
  case "$fp" in
    *[!0-9a-f]* | "") fp="" ;;
  esac
  if [ "${#fp}" -ne 16 ]; then fp=""; fi
fi
plist="${TARGET_BUILD_DIR:-}/${INFOPLIST_PATH:-}"
# BUGSEE_PLISTBUDDY exists for the package tests only (a stand-in for PlistBuddy); builds use the system tool.
plistbuddy="${BUGSEE_PLISTBUDDY:-/usr/libexec/PlistBuddy}"
if [ -n "${TARGET_BUILD_DIR:-}" ] && [ -n "${INFOPLIST_PATH:-}" ] && [ -f "$plist" ]; then
  if [ ! -x "$plistbuddy" ]; then
    if [ -n "$fp" ]; then warn "PlistBuddy was not found, so the token fingerprint was not recorded in the app."; fi
  elif [ -n "$fp" ]; then
    if "$plistbuddy" -c "Set :BugseeBuildTokenFingerprint $fp" "$plist" >/dev/null 2>&1 ||
      "$plistbuddy" -c "Add :BugseeBuildTokenFingerprint string $fp" "$plist" >/dev/null 2>&1; then
      note "recorded a fingerprint of BUGSEE_APP_TOKEN in the app's Info.plist, so the app can warn when it is launched with another token."
    else
      warn "could not record the token fingerprint in $plist."
    fi
  else
    # No entry to write: remove one an earlier build left. A key that is still there afterwards means the removal failed.
    if "$plistbuddy" -c "Print :BugseeBuildTokenFingerprint" "$plist" >/dev/null 2>&1 &&
      ! "$plistbuddy" -c "Delete :BugseeBuildTokenFingerprint" "$plist" >/dev/null 2>&1; then
      warn "could not remove the token fingerprint left in $plist by an earlier build; the app may warn about a token it no longer has. Clean the build folder."
    fi
  fi
fi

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
  warn "$lib was not found, so the dSYMs were not uploaded. The script needs bugsee-find-cli.sh in its own folder: a copy of it made outside the @bugsee/capacitor package must be copied together with that file."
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
