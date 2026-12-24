#!/usr/bin/env bash
# Starts a native PostgreSQL 18 server with the fixture's seed, for CI's macOS PostgreSQL harness
# targets, because the macOS runners have no Docker. It listens on 127.0.0.1:5432 and asks for
# SCRAM there, as the Docker fixture does. The local socket trusts the setup below.
#
#   bash scripts/fixtures/postgresql-native-server.sh <work folder> <seed.sql>
#
# An arm64 Mac takes Homebrew's build. Homebrew has no built packages for an Intel Mac, and its
# build from source takes over 25 minutes with the dependencies. So an Intel Mac builds the
# fixture's version here from the pinned source, with only what the seed and the harness use. Linux
# builds it too, so the script can be checked in a container on a developer's machine. The build
# needs a C compiler, make, perl, bison and flex, which Apple's command line tools have.
#
# The server runs as a daemon and ends with the runner.
set -euo pipefail
version=18.6
sha256=555610c24d53e4316da5b7d3fc25c279d96856d5e0e23ee308c328c5fa881d9f
seed="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
work="$(mkdir -p "$1" && cd "$1" && pwd)"
cd "$work"
if [ "$(uname -s)-$(uname -m)" = Darwin-arm64 ]; then
  brew install postgresql@18
  bin="$(brew --prefix postgresql@18)/bin"
else
  archive="postgresql-$version.tar.bz2"
  curl -fsSL --retry 3 -o "$archive" "https://ftp.postgresql.org/pub/source/v$version/$archive"
  echo "$sha256  $archive" | shasum -a 256 -c -
  tar -xjf "$archive"
  jobs="$(getconf _NPROCESSORS_ONLN)"
  if ! (
    cd "postgresql-$version" &&
      ./configure --prefix="$work/pgsql" --without-icu --without-readline --without-zlib &&
      make -s -j "$jobs" && make -s install && make -s -C contrib/postgres_fdw install
  ) > build.log 2>&1; then
    echo "postgresql-native-server: the build failed" >&2
    tail -40 build.log >&2
    exit 1
  fi
  bin="$work/pgsql/bin"
fi
"$bin/initdb" -D "$work/data" --encoding=UTF8 --locale=C --auth-local=trust \
  --auth-host=scram-sha-256 > initdb.log
"$bin/pg_ctl" -D "$work/data" -l "$work/server.log" -w -t 60 \
  -o "-c listen_addresses=127.0.0.1 -c port=5432 -c unix_socket_directories=/tmp" start || {
  echo "postgresql-native-server: the server did not start" >&2
  cat server.log >&2 || true
  exit 1
}
sql() {
  "$bin/psql" -h /tmp -p 5432 -v ON_ERROR_STOP=1 -q "$@"
}
sql -d postgres -c 'CREATE DATABASE monghoul_provider_test'
sql -d monghoul_provider_test -f "$seed" > seed.log
echo "postgresql-native-server: $("$bin/postgres" --version) is up on 127.0.0.1:5432"
