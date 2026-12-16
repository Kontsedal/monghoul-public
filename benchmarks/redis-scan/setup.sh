#!/bin/sh
# Loads the keys that run.sh reads.
#
#   sh setup.sh
#
# Database 0 gets KEYS keys (default 10,000,000) in three groups:
#
#   session:<n>   98.9%   a string with a 32 character value
#   user:<n>       1.0%   a hash with three fields
#   order:<n>      0.1%   a string
#
# The script empties the whole server first. CONTAINER names the Docker container (default
# redis-scan).

CONTAINER="${CONTAINER:-redis-scan}"
KEYS="${KEYS:-10000000}"

docker exec -i "$CONTAINER" sh -s "$KEYS" <<'EOF'
KEYS="$1"
SESSIONS=$((KEYS * 989 / 1000))
USERS=$((KEYS / 100))
ORDERS=$((KEYS / 1000))
BATCH=100000

redis-cli FLUSHALL >/dev/null
started=$(date +%s)

# One EVAL writes one batch, so the server is busy for one batch at a time.
load() {
  script="$1"; total="$2"
  from=1
  while [ "$from" -le "$total" ]; do
    to=$((from + BATCH - 1))
    [ "$to" -gt "$total" ] && to="$total"
    redis-cli EVAL "$script" 0 "$from" "$to" >/dev/null
    from=$((to + 1))
  done
}

load "for i = tonumber(ARGV[1]), tonumber(ARGV[2]) do redis.call('SET', 'session:' .. i, string.format('%032d', i)) end" "$SESSIONS"
load "for i = tonumber(ARGV[1]), tonumber(ARGV[2]) do redis.call('HSET', 'user:' .. i, 'name', 'user ' .. i, 'plan', 'free', 'logins', i % 100) end" "$USERS"
load "for i = tonumber(ARGV[1]), tonumber(ARGV[2]) do redis.call('SET', 'order:' .. i, 'paid') end" "$ORDERS"

echo "load:     $(( $(date +%s) - started )) s"

# The last growth of the hash table is not finished when the load ends. The server moves the keys
# to the larger table a little at a time. Wait for the end, so that every measurement reads a
# table of one size, and print how long it took.
waited=0
while redis-cli DEBUG HTSTATS 0 | grep -q 'rehashing target'; do
  sleep 1
  waited=$((waited + 1))
done
echo "rehash:   finished ${waited} s after the load"

echo "version:  $(redis-cli INFO server | grep '^redis_version:' | cut -d: -f2 | tr -d '\r')"
echo "dbsize:   $(redis-cli DBSIZE)"
echo "memory:   $(redis-cli INFO memory | grep '^used_memory_human:' | cut -d: -f2 | tr -d '\r')"
echo "sessions: $SESSIONS, users: $USERS, orders: $ORDERS"
echo "--- DEBUG HTSTATS 0"
redis-cli DEBUG HTSTATS 0
EOF
