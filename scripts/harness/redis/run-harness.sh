#!/usr/bin/env bash
# Runs a compiled Redis harness and checks what it printed, as the ClickHouse harness's runner
# does.
#
#   bash scripts/harness/redis/run-harness.sh [launcher ...] <binary>
#
# A zero exit is not enough: a wrong or stale binary can exit 0 and run no check, and the harness
# skips its checks when HARNESS_REDIS_REQUIRED is not 1, so that is refused here. The run passes
# only when the harness prints "Redis harness: all checks pass" and exactly the PASS lines the
# environment asks for: 13 (connect 2, resp3 1, bytes 1, scan 2, stop 4, commands 3), 14 with
# HARNESS_REDIS_CA and HARNESS_REDIS_TLS_PORT (the TLS check), 15 with HARNESS_REDIS_OTHER_CA too
# (the refused CA). The HARNESS_REDIS_* variables pass through.
#
# Before the run it checks that the binary holds no fixture credential: no marker of
# `fixture-credential-markers.txt` (the fixture password prefix, the SSH password) and no line of a
# fixture's TLS private key, server or client. It reads the markers and the keys next to this script
# (CI copies them there) or in the checkout. A scan that cannot run fails the run.
set -u
binary="${*: -1}"
here="$(cd "$(dirname "$0")" && pwd)"
if [ "${HARNESS_REDIS_REQUIRED:-}" != "1" ]; then
  echo "run-harness: HARNESS_REDIS_REQUIRED is not 1, so the harness would skip its checks" >&2
  exit 1
fi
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
clickhouse_key=0
postgresql_key=0
redis_key=0
for key in "$here"/*.key "$here"/../../../docker/*/certs/*.key; do
  [ -f "$key" ] || continue
  # A key counts for its engine by its exact name, never by a word somewhere in its path.
  case "$key" in
    */clickhouse-server.key | */docker/clickhouse/certs/server.key) clickhouse_key=1 ;;
    */postgresql-server.key | */docker/postgresql/certs/server.key) postgresql_key=1 ;;
    */redis-server.key | */docker/redis/certs/server.key) redis_key=1 ;;
  esac
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    if [ "${#line}" -ge 40 ] && [ "${line#-----}" = "$line" ]; then markers+=("$line"); fi
  done < "$key"
done
# Every engine's server key, or the scan fails closed.
if [ "$clickhouse_key" -eq 0 ] || [ "$postgresql_key" -eq 0 ] || [ "$redis_key" -eq 0 ]; then
  echo "run-harness: the ClickHouse, PostgreSQL and Redis fixture keys are all needed for the scan" >&2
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
want=13
if [ -n "${HARNESS_REDIS_CA:-}" ] && [ -n "${HARNESS_REDIS_TLS_PORT:-}" ]; then
  want=14
  [ -n "${HARNESS_REDIS_OTHER_CA:-}" ] && want=15
fi
log="$(mktemp)"
if "$@" >"$log" 2>&1; then code=0; else code=$?; fi
cat "$log"
passes="$(grep -c '^PASS ' "$log" || true)"
if [ "$code" -ne 0 ]; then
  echo "run-harness: the harness exited $code" >&2
  exit 1
fi
if ! grep -qx 'Redis harness: all checks pass' "$log"; then
  echo 'run-harness: no "Redis harness: all checks pass" line' >&2
  exit 1
fi
if [ "$passes" -ne "$want" ]; then
  echo "run-harness: $passes PASS lines, not $want" >&2
  exit 1
fi
rm -f "$log"
echo "run-harness: $want of $want checks pass"
