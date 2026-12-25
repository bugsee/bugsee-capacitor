#!/bin/sh
# Bugsee: register an Xcode archive. Run it from the Archive post-action of the app's scheme (documented in docs/ios-build-registration.md
# of the bugsee/bugsee-capacitor repository).
#
#   BUGSEE_APP_TOKEN   the app token. Unset, empty or the template placeholder token (00000000-0000-4000-8000-000000000000): the post-action does nothing and the archive is unaffected.
#   BUGSEE_POST_ACTION_TIMEOUT   seconds the CLI may run before it is stopped (default 900; 0 = no limit). A stopped run is a warning, never a failed archive.
#   BUGSEE_POST_ACTION_LOG   the absolute path of the log file below, when it should be somewhere you can collect it (a CI job's artifacts folder, say).
#   BUGSEE_*           the CLI's own switches (`bugsee-cli xcode post-action --help`), for example BUGSEE_BUILD_INFO_ENABLED=0 to switch it off.
#
# It calls `bugsee-cli xcode post-action --force-foreground` (the public @bugsee/cli package), found as bugsee-find-cli.sh describes. The CLI
# itself decides whether the archive is registered (an Archive of a Release configuration, by default), registers it with its VCS, machine
# and Xcode version, collects the dependency graph and uploads the dSYMs. It runs in the foreground so that the result is in the archive log
# (the CLI's default is a detached process that logs to a file) and so that a CI job does not end before it does: a run that takes longer
# than BUGSEE_POST_ACTION_TIMEOUT is stopped together with the processes it started.
#
# xcodebuild does not print the output of a scheme post-action, so the script also writes its notes, the CLI's output and its warnings to
# $PROJECT_TEMP_DIR/bugsee-post-action.log (the system temporary folder when Xcode does not set it; BUGSEE_POST_ACTION_LOG replaces the path).
#
# This script never fails the archive: a missing token, a missing CLI or a failed registration is reported as a note or a warning and the
# exit status is 0. The token is read from the environment only; it is never put on a command line or printed.

# A stop signal (Xcode's Stop, a cancelled CI job) before the real handler below is installed still ends with status 0.
trap 'exit 0' HUP INT TERM
trap '' PIPE # a closed stdout is not a reason to end the script
default_log="${PROJECT_TEMP_DIR:-${TMPDIR:-/tmp}}/bugsee-post-action.log"
log="${BUGSEE_POST_ACTION_LOG:-$default_log}"
# Prints a line and appends it to the log file (an unwritable folder is not a reason to fail).
# The log first: a closed stdout (a reader that is gone) must not cost the record.
say() { printf '%s\n' "$1" >> "$log" 2>/dev/null || true; ( printf '%s\n' "$1" ) 2>/dev/null || true; }
# (The stdout write is in a subshell: a bash that fails to write keeps the text buffered and would flush it into the next redirect, the log's.)
note() { say "note: Bugsee: $*"; }
warn() { say "warning: Bugsee: $*"; }

# A fresh log for every run. `true` rather than `:`: a failed redirection on a special built-in ends a POSIX shell such as dash.
# The path with its folder resolved (symbolic links, `//`, `..`), to tell whether two spellings name the same file.
canon() { d=$(cd "$(dirname "$1")" 2>/dev/null && pwd -P) && printf '%s/%s' "$d" "$(basename "$1")" || printf '%s' "$1"; }
same_log() { [ "$1" = "$2" ] || [ "$(canon "$1")" = "$(canon "$2")" ] || [ "$1" -ef "$2" ]; }
bad_log=""
if ! true > "$log" 2>/dev/null; then
  # A log path of the user's own that cannot be written (a folder that does not exist, a typo) must not leave no trace at all.
  if ! same_log "$log" "$default_log"; then
    bad_log="$log"
    log="$default_log"
    true > "$log" 2>/dev/null || true
  fi
fi
# A log of the user's own leaves the default one behind from an earlier run: say where this run's is (it would otherwise read as this run's).
if ! same_log "$log" "$default_log"; then printf 'The log of the latest run is %s\n' "$log" > "$default_log" 2>/dev/null || true; fi
if [ -n "$bad_log" ]; then warn "BUGSEE_POST_ACTION_LOG ($bad_log) cannot be written; the log is $log instead."; fi

# Prints the pids of everything that runs under process $1 (children, their children, ...), from the process table. Process groups are not
# an option: a script run by Xcode or a CI job has no terminal, and without one a POSIX shell cannot put a job in a group of its own.
descendants() {
  ps -A -o pid= -o ppid= 2>/dev/null | awk -v root="$1" '
    { kids[$2] = kids[$2] " " $1 }
    END {
      n = 1; q[1] = root
      for (i = 1; i <= n; i++) { m = split(kids[q[i]], c, " "); for (j = 1; j <= m; j++) q[++n] = c[j] }
      for (k = 2; k <= n; k++) print q[k]
    }'
}
# Prints those of the pids given that are still running (a list from the process table may name its own, already finished helpers).
# Sends signal $1 to each of the other pids that is still running at the moment it is signalled (a pid of a helper that has finished since the
# process table was read, such as the subshell of the command substitution that read it, is skipped rather than signalled).
sigall() { sig="$1"; shift; for p in "$@"; do if kill -0 "$p" 2>/dev/null; then kill "-$sig" "$p" 2>/dev/null || true; fi; done; }
live() { for p in "$@"; do if kill -0 "$p" 2>/dev/null; then printf '%s ' "$p"; fi; done; }
# Stops process $1 and everything under it: the whole tree is collected first (a child is reparented once its parent dies), asked to stop,
# and, after a short grace period (the second argument, in seconds), forced.
stop_tree() {
  tree="$1 $(descendants "$1")"
  # shellcheck disable=SC2086 # a list of pids, word splitting intended
  # shellcheck disable=SC2086
  sigall TERM $tree
  if [ "${2:-0}" -gt 0 ]; then
    sleep "$2"
    tree=$(live $tree) # a pid that ended meanwhile may be someone else's now
  fi
  # What the survivors started during the grace period is collected again, so that it does not escape the KILL.
  more=""
  for p in $tree; do more="$more $(descendants "$p")"; done
  # Frozen before the last collection, so that a survivor cannot start one more process meanwhile.
  # shellcheck disable=SC2086
  sigall STOP $tree $more
  for p in $tree $more; do more="$more $(descendants "$p")"; done
  # shellcheck disable=SC2086
  sigall KILL $tree $more
}

# State of the run, for the traps below. The traps come first so that a stop signal at any later point still ends with status 0.
work=""
pid=""
watchdog=""
output=""
stage="" # "running" while the CLI is started and not yet reaped, then "finished"
cleanup() { if [ -n "$work" ]; then rm -rf "$work"; fi; }
# Prints the CLI's output the way it is logged: its `error:` lines rewritten to `warning:`, like the dSYM phase does, so that Xcode does not
# count them as build errors.
emit() {
  text=$(printf '%s\n' "$1" | sed -e 's/^\([[:space:]]*\)error:/\1warning:/' -e 's/: error:/: warning:/g')
  say "$text"
}
trap cleanup EXIT
# Xcode's Stop or a CI job's cancellation (HUP, INT, TERM): take the CLI down with this script instead of leaving it (and its token) running,
# keep what it had written in the log, and exit 0.
trap '
  # One stop is handled once: further signals (a CI job sends several) wait for it to end, and it is only ever logged once.
  trap "" HUP INT TERM
  # A watchdog that is already stopping the CLI is left to finish its grace period first: it ignores signals from here on, and the
  # processes that ignored its request are forced when it is done.
  if [ -n "$work" ] && [ -e "$work/timeout" ] && [ -n "$watchdog" ]; then wait "$watchdog" 2>/dev/null || true; fi
  # Everything under this script goes (the CLI and what it started, the watchdog and its sleep), found from the process table rather than from
  # the pids kept above, which a signal between starting a job and recording its pid would miss. Frozen first, so that nothing forks meanwhile.
  first=$(live $(descendants "$$"))
  # shellcheck disable=SC2086
  sigall STOP $first $pid $watchdog
  # Both lists: a process that exited between the two has left its children to pid 1, and they were stopped.
  # shellcheck disable=SC2086,SC2046
  sigall KILL $first $(descendants "$$") $pid $watchdog # the recorded pids too: without ps the process table finds nothing
  # The record: what the CLI had printed and why the run ended. A run whose CLI was already reaped (the grace period of a timeout) has no
  # "stopped before it finished"; its timeout is what is told.
  if [ -n "$work" ] && [ -f "$work/out" ]; then output=$(cat "$work/out" 2>/dev/null); if [ -n "$output" ]; then emit "$output"; fi; fi
  if [ -n "$work" ] && [ -e "$work/timeout" ]; then warn "bugsee-cli ran longer than BUGSEE_POST_ACTION_TIMEOUT (${limit}s) and was being stopped when the script itself received a stop signal."; fi
  if [ "$stage" = running ]; then warn "the build registration was stopped before it finished (the script received a stop signal); the build may not be registered."; fi
  cleanup
  exit 0
' HUP INT TERM

token=$(printf '%s' "${BUGSEE_APP_TOKEN:-}" | tr -d '[:space:]')
# The template placeholder token counts as no token (an upload with it can never succeed, and a fingerprint of it would make the app warn once it runs with the real token).
[ "$token" = "00000000-0000-4000-8000-000000000000" ] && token=""
# The token goes to the CLI alone (set in its own subshell below): not to the watchdog, `ps`, `awk` or `sleep` that this script starts.
unset BUGSEE_APP_TOKEN
if [ -z "$token" ]; then
  note "BUGSEE_APP_TOKEN is not set; skipping the build registration and the dSYM upload."
  exit 0
fi

lib="$(dirname "$0")/bugsee-find-cli.sh"
if [ ! -f "$lib" ]; then
  warn "$lib was not found, so the build was not registered. The script needs bugsee-find-cli.sh in its own folder: a copy of it made outside the @bugsee/capacitor package must be copied together with that file."
  exit 0
fi
. "$lib"

cli=$(find_cli)
if [ -z "$cli" ]; then
  warn "bugsee-cli was not found, so the build was not registered. Add @bugsee/cli to devDependencies (npm install --save-dev @bugsee/cli) or put bugsee-cli on PATH."
  exit 0
fi

# The CLI runs in the background with its output in a file, so that a wall-clock limit can stop it (a hung upload would otherwise hold the
# archive for ever, and a CI job with it). Nothing is piped: a child that outlives the CLI cannot keep this script waiting for the output.
given="${BUGSEE_POST_ACTION_TIMEOUT:-900}"
# Only surrounding whitespace is trimmed; a space inside the value is not a number.
limit=$(printf '%s' "$given" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
case "$limit" in
  '' | *[!0-9]*)
    warn "BUGSEE_POST_ACTION_TIMEOUT must be a number of seconds ('$given' is not); using 900."
    limit=900
    ;;
esac
while :; do case "$limit" in 0?*) limit="${limit#0}" ;; *) break ;; esac; done
# More than six digits (over eleven days) is no limit in practice, and keeps the numeric comparisons below in range.
if [ "${#limit}" -gt 6 ]; then limit=999999; fi
if [ "$limit" -gt 0 ] && [ -z "$(ps -o ppid= -p "$$" 2>/dev/null | tr -d '[:space:]')" ]; then
  warn "ps is missing or does not work here, so BUGSEE_POST_ACTION_TIMEOUT cannot be applied; the CLI runs without a time limit."
  limit=0
fi
# A private folder for the CLI's output and the timeout marker (a predictable name next to a mktemp file could be planted by another user).
work=""
for base in "${TMPDIR:-/tmp}" "${PROJECT_TEMP_DIR:-/tmp}" /tmp; do
  work=$(mktemp -d "$base/bugsee-post-action.XXXXXX" 2>/dev/null) && break
  work=""
done
if [ -z "$work" ]; then
  warn "could not create a temporary folder for the CLI's output, so the build was not registered."
  exit 0
fi
out_file="$work/out"
note "registering the build with $cli"

rc=0
stage=running
# The CLI gets the default SIGPIPE back (this script ignores it); `exec` keeps the pid, which the watchdog checks. (A background job of a
# non-interactive shell starts with SIGINT and SIGQUIT ignored, and that cannot be undone from here: the script stops the CLI with STOP and KILL.)
( trap - PIPE; BUGSEE_APP_TOKEN="$token"; export BUGSEE_APP_TOKEN; exec "$cli" xcode post-action --force-foreground ) >"$out_file" 2>&1 &
pid=$!
# The watchdog is a subshell with no output of its own (an orphaned `sleep` must not hold Xcode's pipe open). When the limit passes it leaves a
# marker file, asks the CLI and what it started to stop and, after a short grace period, forces them.
if [ "$limit" -gt 0 ]; then
  (
    sleep "$limit" || exit 0 # killed early (the CLI finished): nothing to do
    # From here the watchdog finishes what it started even when the script is stopped meanwhile: the stop trap waits for it, so that the grace
    # period ends with the KILL of everything that ignored the request.
    trap '' HUP INT TERM
    # The run must still be this script's: when the script was killed (no trap ran) or the CLI is gone, its pid may belong to someone else now.
    [ "$(ps -o ppid= -p "$pid" 2>/dev/null | tr -d '[:space:]')" = "$$" ] || exit 0
    true > "$work/timeout" || exit 0 # the script's work folder is gone: this run is over
    stop_tree "$pid" 2
  ) >/dev/null 2>&1 &
  watchdog=$!
fi
wait "$pid" 2>/dev/null || rc=$?
pid="" # reaped: its number may be reused now
stage=finished
# The CLI is done: nothing is left to stop but the watchdog, which this script ends itself within moments. A stop signal from here on is ignored,
# so that the result below is always logged completely (a run that is about to end cannot be cut in the middle of its record).
trap '' HUP INT TERM
timed_out=0
if [ -n "$watchdog" ]; then
  if [ -e "$work/timeout" ]; then
    # The limit passed (a run that ended in the same instant is reported as stopped too). Let the watchdog finish forcing what ignored the request.
    timed_out=1
    wait "$watchdog" 2>/dev/null || true
  else
    # Frozen first, so that it cannot start a process while its children are collected; then all of them are killed. The variable is cleared
    # first: a stop signal now must not wait for a watchdog that is frozen.
    w="$watchdog"
    watchdog=""
    sigall STOP "$w"
    # shellcheck disable=SC2046
    sigall KILL $(descendants "$w") "$w"
    wait "$w" 2>/dev/null || true
  fi
  watchdog="" # reaped: its number may be reused now
fi
output=$(cat "$out_file" 2>/dev/null)
if [ -n "$output" ]; then emit "$output"; fi
# The CLI exits 0 when the network is down and ends the run with a one-line JSON summary (build_registered, dsym_uploaded, ...); a false in it is
# a warning too. A run the CLI gates out (a Debug configuration, for example) prints no summary and gets no warning.
case "$output" in
  *'"build_registered":false'*) warn "the build was not registered (see the CLI's output above)." ;;
esac
case "$output" in
  *'"dsym_uploaded":false'*) warn "the dSYMs were not uploaded (see the CLI's output above). Native crashes of this build may be unsymbolicated." ;;
esac
if [ "$timed_out" = 1 ]; then
  warn "bugsee-cli ran longer than BUGSEE_POST_ACTION_TIMEOUT (${limit}s) and was stopped; the build may not be registered and its dSYMs may not be uploaded. The archive is unaffected. Raise BUGSEE_POST_ACTION_TIMEOUT (seconds, 0 for no limit) if the upload needs longer."
elif [ "$rc" -ne 0 ]; then
  warn "the build registration did not complete (bugsee-cli exit status $rc); the archive is unaffected."
fi
exit 0
