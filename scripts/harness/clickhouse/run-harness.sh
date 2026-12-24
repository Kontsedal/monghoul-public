#!/usr/bin/env bash
# Runs a compiled ClickHouse harness and checks what it printed, as the PostgreSQL harness's
# runner does.
#
#   bash scripts/harness/clickhouse/run-harness.sh [launcher ...] <binary>
#
# A zero exit is not enough: a wrong or stale binary can exit 0 and run no check, and the harness
# skips its checks when HARNESS_CLICKHOUSE_REQUIRED is not 1. The run passes only when the harness
# prints "ClickHouse harness: all checks pass" and exactly fifteen PASS lines (connect 2,
# settings 3, stream 3, stop 3, writes 3, parse 1). The HARNESS_CLICKHOUSE_* variables pass
# through.
#
# Before the run it checks that the binary holds no fixture credential: no marker of
# `fixture-credential-markers.txt` (the fixture password prefix, the SSH password) and no line of
# a fixture's TLS private key. It reads the markers and the keys next to this script
# (CI copies them there) or in the checkout. A scan that cannot run fails the run.
set -u
binary="${*: -1}"
here="$(cd "$(dirname "$0")" && pwd)"
markers_file="$here/fixture-credential-markers.txt"
[ -f "$markers_file" ] || markers_file="$here/../../lib/fixture-credential-markers.txt"
if [ ! -f "$markers_file" ] || [ ! -f "$binary" ]; then
  echo "run-harness: cannot scan $binary for fixture credentials" >&2
  exit 1
fi
markers=()
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [ -n "$line" ] && markers+=("$line")
done < "$markers_file"
keys=0
clickhouse_key=0
postgresql_key=0
for key in "$here"/*.key "$here"/../../../docker/*/certs/server.key; do
  [ -f "$key" ] || continue
  keys=$((keys + 1))
  case "$key" in
    */clickhouse-server.key | */docker/clickhouse/certs/server.key) clickhouse_key=1 ;;
    */postgresql-server.key | */docker/postgresql/certs/server.key) postgresql_key=1 ;;
  esac
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    if [ "${#line}" -ge 40 ] && [ "${line#-----}" = "$line" ]; then markers+=("$line"); fi
  done < "$key"
done
# Both fixture keys, or the scan fails closed.
if [ "$keys" -eq 0 ] || [ "$clickhouse_key" -eq 0 ] || [ "$postgresql_key" -eq 0 ]; then
  echo "run-harness: the ClickHouse and the PostgreSQL fixture keys are both needed for the scan" >&2
  exit 1
fi
for marker in "${markers[@]}"; do
  if grep -aqF -- "$marker" "$binary"; then
    echo "run-harness: $binary holds a fixture credential" >&2
    exit 1
  elif [ $? -ne 1 ]; then
    echo "run-harness: cannot scan $binary for fixture credentials" >&2
    exit 1
  fi
done
log="$(mktemp)"
if "$@" >"$log" 2>&1; then code=0; else code=$?; fi
cat "$log"
passes="$(grep -c '^PASS ' "$log" || true)"
if [ "$code" -ne 0 ]; then
  echo "run-harness: the harness exited $code" >&2
  exit 1
fi
if ! grep -qx 'ClickHouse harness: all checks pass' "$log"; then
  echo 'run-harness: no "ClickHouse harness: all checks pass" line' >&2
  exit 1
fi
if [ "$passes" -ne 15 ]; then
  echo "run-harness: $passes PASS lines, not 15" >&2
  exit 1
fi
rm -f "$log"
echo "run-harness: 15 of 15 checks pass"
