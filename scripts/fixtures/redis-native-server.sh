#!/usr/bin/env bash
# Starts a native Redis server with the fixture's users and seed, for CI's macOS Redis harness
# targets, because the macOS runners have no Docker. It takes `redis-server` from the path, or
# installs Homebrew's on macOS, and starts it on 127.0.0.1:6379 with the fixture's ACL file and
# DEBUG on, and TLS on 6380 with the fixture's certificate when the build has TLS. A build with no
# TLS runs plain only. The work folder's `tls` file says which (yes or no), so the harness step
# can ask for 15 checks or 13. Then it loads `seed.redis` and `seed-redis74.redis` (no module
# seed: a Homebrew build has no JSON module).
#
#   bash scripts/fixtures/redis-native-server.sh <work folder> <checkout>
#
# The server runs as a daemon and ends with the runner. In a `redis` container the image's
# `redis-server` is on the path, so the script can be checked on a developer's machine.
set -euo pipefail
work="$(mkdir -p "$1" && cd "$1" && pwd)"
root="$(cd "$2" && pwd)"
cd "$work"
if ! command -v redis-server >/dev/null 2>&1; then
  case "$(uname -s)" in
    Darwin) brew install redis >/dev/null ;;
    *) echo "redis-native-server: no redis-server on the path, and only macOS installs one" >&2; exit 1 ;;
  esac
fi
cp "$root/docker/redis/users.acl" "$root/docker/redis/certs/server.crt" \
  "$root/docker/redis/certs/server.key" "$root/docker/redis/certs/ca.crt" .
start() {
  redis-server --port 6379 --bind 127.0.0.1 "$@" --aclfile "$work/users.acl" --save '' \
    --appendonly no --dir "$work" --enable-debug-command yes --daemonize yes \
    --logfile "$work/server.log"
}
if start --tls-port 6380 --tls-cert-file "$work/server.crt" --tls-key-file "$work/server.key" \
  --tls-ca-cert-file "$work/ca.crt" --tls-auth-clients optional 2>tls-start.log; then
  echo yes > tls
elif [ "$(uname -s)" = Darwin ]; then
  # Homebrew's Redis has TLS: a TLS start that fails on macOS is a failure, not a plain run.
  echo "redis-native-server: the TLS start failed" >&2
  cat tls-start.log server.log >&2 || true
  exit 1
else
  start
  echo no > tls
fi
cli() {
  redis-cli --user monghoul_admin --pass monghoul-fixture-admin --no-auth-warning "$@"
}
for _ in $(seq 1 50); do
  cli ping >/dev/null 2>&1 && break
  sleep 0.2
done
if ! cli ping >/dev/null 2>&1; then
  echo "redis-native-server: the server did not start" >&2
  cat server.log >&2 || true
  exit 1
fi
cli < "$root/tests/fixtures/redis/seed.redis" > seed.log 2>&1
cli < "$root/tests/fixtures/redis/seed-redis74.redis" >> seed.log 2>&1
# The facts the seed must give, as the fixture's start.sh checks them.
fail() {
  echo "redis-native-server: the seed failed: $1" >&2
  cat seed.log >&2
  exit 1
}
got0="$(cli -n 0 DBSIZE)"
[ "$got0" = "24" ] || fail "database 0 holds $got0 keys, not 24"
got1="$(cli -n 1 DBSIZE)"
[ "$got1" = "200000" ] || fail "database 1 holds $got1 keys, not 200000"
groups="$(cli -n 0 XINFO GROUPS stream:events | grep -cx name || true)"
[ "$groups" = "2" ] || fail "the stream has $groups groups, not 2"
version="$(redis-server --version | sed -E 's/.*v=([^ ]+).*/\1/')"
echo "redis-native-server: Redis $version is up on 127.0.0.1:6379, TLS $(cat tls)"
