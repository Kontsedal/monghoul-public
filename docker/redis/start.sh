#!/bin/sh
# Starts one server of the Redis test fixture and seeds it (docker-compose.redis-test.yml).
# Redis has no init folder, so this script starts the server, waits for PING, runs the shared
# seed and the server's own seed through the CLI, checks the result, and then writes the seed hash
# to database 15. The health check reads that key, so the
# fixture is healthy only after the whole seed ran and holds what it should. The data directory
# is a tmpfs: each start begins from the seed.
#
#   start.sh <server binary> <own seed file> <keys of database 0> [server arguments...]
#
# The CLI prints an error reply with its own prefix or none (SYNTAXERR, BUSYGROUP, a module's
# bare text), so the check reads facts, not the log: the key counts of databases 0 and 1 and the
# stream's two groups.
set -eu
server="$1"
own_seed="$2"
keys0="$3"
shift 3
cli() {
  redis-cli --user monghoul_admin --pass monghoul-fixture-admin --no-auth-warning "$@"
}
"$server" --port 6379 \
  --tls-port 6380 \
  --tls-cert-file /fixture-certs/server.crt \
  --tls-key-file /fixture-certs/server.key \
  --tls-ca-cert-file /fixture-certs/ca.crt \
  --tls-auth-clients optional \
  --aclfile /fixture/users.acl \
  --save '' \
  --appendonly no \
  --dir /data \
  --enable-debug-command yes \
  "$@" &
pid=$!
until cli ping >/dev/null 2>&1; do sleep 0.2; done
# The CLI runs each line of a file as a command and prints each reply; an error reply does not
# stop it, so the seed checks its own result at the end.
cli < /fixture/seeds/seed.redis > /data/seed.log 2>&1
cli < "/fixture/$own_seed" >> /data/seed.log 2>&1
fail() {
  echo "The Redis fixture seed failed: $1" >&2
  cat /data/seed.log >&2
  kill "$pid"
  exit 1
}
got0="$(cli -n 0 DBSIZE)"
[ "$got0" = "$keys0" ] || fail "database 0 holds $got0 keys, not $keys0"
got1="$(cli -n 1 DBSIZE)"
[ "$got1" = "200000" ] || fail "database 1 holds $got1 keys, not 200000"
groups="$(cli -n 0 XINFO GROUPS stream:events | grep -cx name || true)"
[ "$groups" = "2" ] || fail "the stream has $groups groups, not 2"
cli -n 15 SET monghoul:fixture:seed "${MONGHOUL_RD_SEED_SHA:-unset}" > /dev/null
wait "$pid"
