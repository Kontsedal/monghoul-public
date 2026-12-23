#!/usr/bin/env bash
# Runs a compiled PostgreSQL harness and checks what it printed.
#
#   bash scripts/harness/postgresql/run-harness.sh [launcher ...] <binary>
#
# A zero exit is not enough: a wrong or stale binary can exit 0 and run no check. The run passes
# only when the harness prints "PostgreSQL harness: all checks pass" and exactly nine PASS lines
# (three parse checks and six driver checks, the commit and the grid apply among them). The
# HARNESS_POSTGRESQL_* variables pass through.
set -u
log="$(mktemp)"
if "$@" >"$log" 2>&1; then code=0; else code=$?; fi
cat "$log"
passes="$(grep -c '^PASS ' "$log" || true)"
if [ "$code" -ne 0 ]; then
  echo "run-harness: the harness exited $code" >&2
  exit 1
fi
if ! grep -qx 'PostgreSQL harness: all checks pass' "$log"; then
  echo 'run-harness: no "PostgreSQL harness: all checks pass" line' >&2
  exit 1
fi
if [ "$passes" -ne 9 ]; then
  echo "run-harness: $passes PASS lines, not 9" >&2
  exit 1
fi
rm -f "$log"
echo "run-harness: 9 of 9 checks pass"
