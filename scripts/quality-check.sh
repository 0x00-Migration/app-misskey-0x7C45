#!/bin/sh
# The 「优秀」 stability checks, in about 10 minutes:
#
#   1. the end-to-end tests (e2e/, `acdev test`) twice in a row on the same data directories ($out/home): the second
#      pass runs on the data the first one left (its tests sign in as the administrator the first pass made: only the
#      "first account becomes admin" test, which always takes a new data directory, runs initdb in pass 2). After each
#      pass every backend line of every app session is searched for "unhandled", "uncaught", "Error:" and PostgreSQL's
#      "ERROR:", the pages' lines for uncaught errors and unhandled rejections; any hit fails the check. Then no
#      PostgreSQL or Valkey process of those data directories may be left running.
#   2. quality/stability.e2e.ts (MISSKEY_QUALITY=1): note, image, reaction, follow and a profile setting survive a full
#      quit; closing the last window shuts the backend down cleanly (its shutdown lines, no PostgreSQL/Valkey left) and
#      reopening works; the backend killed with SIGKILL (PostgreSQL and Valkey left running): the next start ends them
#      and the data is intact.
#   3. with MISSKEY_INSTALLED_XDG (a folder `acdev install` installed the package into): quality/installed.e2e.ts.
#
#   scripts/quality-check.sh
#
# QUALITY_OUT   where the logs, data directories and screenshots go (default: a new mktemp -d); printed at the start.
# Exit 0 and "quality-check: PASS" when everything passed.
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
out=${QUALITY_OUT:-$(mktemp -d)}
mkdir -p "$out"
cd "$root"

fails=0
pass() { echo "PASS  $*"; }
fail() { echo "FAIL  $*"; fails=$((fails + 1)); }

echo "quality-check: logs, data and screenshots in $out"

# The run's summary line, e.g. "acdev test: 5 tests in 1 file: 5 passed, 0 failed".
summary() { grep '^acdev test: [0-9]* tests* in' "$1" | tail -n 1; }
# Every test of the run ran and passed (none failed, skipped or filtered out).
all_passed() {
  _s=$(summary "$1")
  _n=$(echo "$_s" | sed -n 's/^acdev test: \([0-9]*\) tests\{0,1\} in [0-9]* files\{0,1\}: \([0-9]*\) passed, 0 failed$/\1 \2/p')
  [ -n "$_n" ] && [ "${_n% *}" = "${_n#* }" ]
}

# Backend lines of the saved session logs (the runtime prefixes them with "[misskey#backend]") that match $2.
backend_lines() { # $1 = logs dir, $2 = pattern
  if [ -d "$1" ]; then grep -h 'misskey#backend' "$1"/*.log 2>/dev/null | grep -E "$2" || true; fi
}

# Uncaught errors ("page error") and unhandled rejections of the pages (and their workers).
page_errors() { # $1 = logs dir
  if [ -d "$1" ]; then grep -h -E 'page error|[Uu]nhandled rejection' "$1"/*.log 2>/dev/null | grep -v 'misskey#backend' || true; fi
}

# PostgreSQL and Valkey processes whose working directory is under $1.
services_under() {
  for p in /proc/[0-9]*; do
    c=$(readlink "$p/cwd" 2>/dev/null) || continue
    case $c in "$1"*) ;; *) continue ;; esac
    cmd=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null | cut -c1-120)
    case $cmd in *postgres*|*valkey*) echo "${p#/proc/} $cmd" ;; esac
  done
}

ERRORS='[Uu]nhandled|[Uu]ncaught|Error:|ERROR:'

# The log checks must not pass on missing logs: every app session of the run saved its log (e2e/helpers.ts; it throws
# on an empty or unreadable log), there are as many as the tests open, and each shows the backend started.
sessions_ok() { # $1 = logs dir, $2 = expected sessions, $3 = label
  _n=$(find "$1" -name '*.log' 2>/dev/null | wc -l)
  _started=0
  for _f in "$1"/*.log; do
    [ -f "$_f" ] && grep -q '\[misskey#backend\] started' "$_f" && _started=$((_started + 1))
  done
  if [ "$_n" = "$2" ] && [ "$_started" = "$2" ]; then pass "$3: $_n app session logs, each with \"[misskey#backend] started\""
  else fail "$3: $_n app session logs ($2 expected), $_started with \"[misskey#backend] started\""; fi
}

# The error scans of one run's logs.
scan_logs() { # $1 = logs dir, $2 = label
  _hits=$(backend_lines "$1" "$ERRORS")
  if [ -z "$_hits" ]; then pass "$2: no unhandled/uncaught/Error:/ERROR: line in the backend logs"
  else fail "$2: backend logs name errors:"; echo "$_hits" | cut -c1-300 | head -n 20; fi
  _hits=$(page_errors "$1")
  if [ -z "$_hits" ]; then pass "$2: no page error"
  else fail "$2: page errors:"; echo "$_hits" | cut -c1-300 | head -n 20; fi
}

for n in 1 2; do
  t0=$(date +%s)
  dir="$out/pass$n"
  mkdir -p "$dir"
  if MISSKEY_E2E_HOME="$out/home" MISSKEY_E2E_LOGS="$dir/logs" MISSKEY_E2E_EVIDENCE="$dir/evidence" \
    acdev test e2e/ --workers 1 --timeout 300000 > "$dir/test.log" 2>&1 && all_passed "$dir/test.log"; then
    pass "pass $n: $(summary "$dir/test.log") ($(($(date +%s) - t0)) s)"
  else
    fail "pass $n: acdev test e2e/ failed: $(summary "$dir/test.log"); see $dir/test.log"
  fi
  # --workers 1: core.e2e.ts and actions.e2e.ts share $out/home/core, so one file at a time (acdev test runs several at
  # once by default; two sessions on one data directory, and twice the memory).
  # 6 tests (core.e2e.ts and actions.e2e.ts), one session each, and "data survives a full restart" a second one.
  sessions_ok "$dir/logs" 7 "pass $n"
  scan_logs "$dir/logs" "pass $n"
  inits=$(backend_lines "$dir/logs" '\[services\] initdb' | wc -l)
  want=$([ $n = 1 ] && echo 2 || echo 1)
  if [ "$inits" = "$want" ]; then
    pass "pass $n: initdb ran $inits time(s) (the new data directory of 'first account becomes admin'$([ $n = 1 ] && echo ', and the shared one' || echo '; the shared one was reused'))"
  else fail "pass $n: initdb ran $inits time(s), expected $want"; fi
  left=$(services_under "$out/home")
  if [ -z "$left" ]; then pass "pass $n: no PostgreSQL/Valkey process of the e2e data directories left"
  else fail "pass $n: left running:"; echo "$left"; fi
done

dir="$out/stability"
mkdir -p "$dir"
t0=$(date +%s)
if MISSKEY_QUALITY=1 MISSKEY_QUALITY_OUT="$dir/shots" MISSKEY_E2E_HOME="$dir/home" MISSKEY_E2E_LOGS="$dir/logs" \
  MISSKEY_E2E_EVIDENCE="$dir/evidence" acdev test quality/stability.e2e.ts --timeout 400000 > "$dir/test.log" 2>&1 \
  && all_passed "$dir/test.log"; then
  pass "stability: $(summary "$dir/test.log") ($(($(date +%s) - t0)) s)"
else
  fail "stability: $(summary "$dir/test.log"); see $dir/test.log"
fi
sed -n 's/^quality: /      /p' "$dir/test.log" | grep -v '^      *[0-9]* \(/\|postgres: \)' || true
# Two tests, each a session before and one after the quit (or the SIGKILL).
sessions_ok "$dir/logs" 4 stability
scan_logs "$dir/logs" stability
left=$(services_under "$dir/home")
if [ -z "$left" ]; then pass "stability: no PostgreSQL/Valkey process of its data directories left"
else fail "stability: left running:"; echo "$left"; fi

if [ -n "${MISSKEY_INSTALLED_XDG:-}" ]; then
  dir="$out/installed"
  mkdir -p "$dir"
  if MISSKEY_INSTALLED_XDG="$MISSKEY_INSTALLED_XDG" MISSKEY_QUALITY_OUT="$dir/shots" MISSKEY_E2E_LOGS="$dir/logs" \
    MISSKEY_E2E_EVIDENCE="$dir/evidence" acdev test quality/installed.e2e.ts --timeout 400000 > "$dir/test.log" 2>&1 \
    && all_passed "$dir/test.log"; then
    pass "installed: $(summary "$dir/test.log")"
  else fail "installed: $(summary "$dir/test.log"); see $dir/test.log"; fi
  sed -n 's/^installed: /      /p' "$dir/test.log"
  # Before and after the quit.
  sessions_ok "$dir/logs" 2 installed
  scan_logs "$dir/logs" installed
fi

if [ $fails = 0 ]; then echo "quality-check: PASS"; else echo "quality-check: FAIL ($fails)"; exit 1; fi
