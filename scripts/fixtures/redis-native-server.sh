#!/usr/bin/env bash
# Starts a native Redis server with the fixture's users and seed, for CI's macOS Redis harness
# targets, because the macOS runners have no Docker. It takes `redis-server` from the path. With
# none there, an arm64 Mac installs Homebrew's, and an Intel Mac builds the fixture's version from
# the pinned source, because Homebrew has no built packages for it. The script then starts it on 127.0.0.1:6379 with the fixture's ACL file and
# DEBUG on, and TLS on 6380 with the fixture's certificate when the build has TLS. A build with no
# TLS runs plain only. The work folder's `tls` file says which (yes or no), so the harness step
# can ask for 15 checks or 13. Then it loads `seed.redis` and `seed-redis74.redis` (no module
# seed: neither build has the JSON module).
#
#   bash scripts/fixtures/redis-native-server.sh <work folder> <checkout>
#
# The server runs as a daemon and ends with the runner. In a `redis` container the image's
# `redis-server` is on the path, so the script can be checked on a developer's machine.
set -euo pipefail
work="$(mkdir -p "$1" && cd "$1" && pwd)"
root="$(cd "$2" && pwd)"
cd "$work"
# Redis from the pinned source, on the path of this script. An Intel Mac links the OpenSSL that the
# runner image has. Linux takes the system's, so the build can be checked in a container.
build_redis() {
  local version=8.10.3 dir openssl=()
  local sha256=edde778f6bdee7581e42fc139ca9e07e2822212092f7501f99989656e3629d02
  dir="$work/redis-$version"
  curl -fsSL --retry 3 -o redis.tar.gz "https://download.redis.io/releases/redis-$version.tar.gz"
  echo "$sha256  redis.tar.gz" | shasum -a 256 -c -
  tar -xzf redis.tar.gz
  if [ "$(uname -s)" = Darwin ]; then
    for name in openssl@3 openssl@1.1; do
      if [ -f "$(brew --prefix)/opt/$name/include/openssl/ssl.h" ]; then
        openssl=("OPENSSL_PREFIX=$(brew --prefix)/opt/$name")
        break
      fi
    done
    if [ "${#openssl[@]}" -eq 0 ]; then
      echo "redis-native-server: the runner has no OpenSSL headers" >&2
      exit 1
    fi
  fi
  # `src` alone: the top-level make also builds the modules, which the seed does not need.
  if ! make -C "$dir/src" -j "$(getconf _NPROCESSORS_ONLN)" BUILD_TLS=yes MALLOC=libc \
    ${openssl[@]+"${openssl[@]}"} > build.log 2>&1; then
    echo "redis-native-server: the build failed" >&2
    tail -40 build.log >&2
    exit 1
  fi
  PATH="$dir/src:$PATH"
}
if ! command -v redis-server >/dev/null 2>&1; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64) brew install redis >/dev/null ;;
    *) build_redis ;;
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
  # Both macOS builds have TLS: a TLS start that fails on macOS is a failure, not a plain run.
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
