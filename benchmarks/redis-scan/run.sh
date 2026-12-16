#!/bin/sh
# Runs every measurement of the write-up against the keys that setup.sh loaded.
#
#   sh run.sh > results/run-10m.txt 2>&1
#
# Everything runs inside the container, through redis-cli on the loopback interface. The script
# reads database 0 and writes databases 1 to 4, which it empties first. CONTAINER names the
# Docker container (default redis-scan).
#
# Where the numbers come from:
#
#   calls, server time   INFO commandstats, after CONFIG RESETSTAT
#   p50, p99, max call   INFO latencystats, with latency-tracking-info-percentiles "50 99 100"
#   client time          the clock around the redis-cli process
#   PING wait            a second client that sends PING in a loop and keeps the longest wait

CONTAINER="${CONTAINER:-redis-scan}"

docker exec -i "$CONTAINER" sh -s <<'EOF'
now() { date +%s%N; }
ms() { echo $(( ($2 - $1) / 1000000 )); }

stat() { redis-cli INFO commandstats | grep "^cmdstat_$1:" | tr -d '\r'; }
lat() { redis-cli INFO latencystats | grep "^latency_percentiles_usec_$1:" | tr -d '\r'; }
reset() { redis-cli CONFIG RESETSTAT >/dev/null; }

# A second client. It sends PING in a loop and keeps the longest wait in milliseconds. Each PING
# is a new redis-cli process, so the wait on an idle server is the cost of the process.
pinger_start() {
  : > /tmp/ping.on
  (
    max=0; n=0
    while [ -f /tmp/ping.on ]; do
      a=$(now); redis-cli PING >/dev/null; b=$(now)
      d=$(( (b - a) / 1000000 ))
      [ "$d" -gt "$max" ] && max=$d
      n=$((n + 1))
    done
    echo "longest PING wait: ${max} ms over ${n} pings" > /tmp/ping.out
  ) &
  PINGER=$!
  sleep 1
}
pinger_stop() { rm -f /tmp/ping.on; wait "$PINGER"; cat /tmp/ping.out; }

# Follows the cursor for a number of calls, or to the end when the number is 0. Prints the count
# of keys each call returned, one number a line, to $OUT.counts, the keys to $OUT.keys, and leaves
# the cursor in $CURSOR.
#   walk <db> <first cursor> <max calls> <scan arguments...>
walk() {
  db="$1"; CURSOR="$2"; maxcalls="$3"; shift 3
  calls=0
  while :; do
    redis-cli -n "$db" SCAN "$CURSOR" "$@" > /tmp/reply
    CURSOR=$(head -n 1 /tmp/reply)
    tail -n +2 /tmp/reply | grep . >> "$OUT.keys"
    tail -n +2 /tmp/reply | grep -c . >> "$OUT.counts"
    calls=$((calls + 1))
    [ "$CURSOR" = "0" ] && break
    [ "$maxcalls" -gt 0 ] && [ "$calls" -ge "$maxcalls" ] && break
  done
}
summary() {
  awk '{ n++; s += $1; if ($1 == 0) z++; if (n == 1 || $1 < min) min = $1; if ($1 > max) max = $1 }
       END { printf "calls=%d keys=%d min=%d max=%d avg=%.2f empty_calls=%d\n", n, s, min, max, s / n, z }' "$1"
}
fresh() { OUT="/tmp/$1"; rm -f "$OUT.keys" "$OUT.counts"; }

redis-cli CONFIG SET latency-tracking-info-percentiles "50 99 100" >/dev/null
RUN_STARTED=$(date +%s)

echo "=================== server"
redis-cli INFO server | grep -E '^(redis_version|os|hz|io_threads_active):' | tr -d '\r'
echo "dbsize: $(redis-cli DBSIZE)"
redis-cli INFO memory | grep '^used_memory_human:' | tr -d '\r'
redis-cli DEBUG HTSTATS 0 full

echo "=================== idle server, PING wait"
pinger_start; sleep 3; pinger_stop

echo "=================== DBSIZE"
reset; redis-cli DBSIZE; stat dbsize

# ---------------------------------------------------------------- KEYS
for pattern in '*' 'order:*' 'nothing:*'; do
  echo "=================== KEYS $pattern"
  reset; pinger_start
  a=$(now); n=$(redis-cli KEYS "$pattern" | grep -c .); b=$(now)
  pinger_stop
  echo "keys returned: $n, client time: $(ms $a $b) ms"
  stat keys
done

# ---------------------------------------------------------------- SCAN, the whole database
for count in 10 100 1000 10000 100000; do
  echo "=================== SCAN, every key, COUNT $count"
  reset; pinger_start
  a=$(now); n=$(redis-cli --scan --count "$count" | wc -l); b=$(now)
  pinger_stop
  echo "keys returned: $n, client time: $(ms $a $b) ms"
  stat scan; lat scan
done

echo "=================== SCAN 0 with no COUNT"
echo "SCAN 0 returned $(redis-cli SCAN 0 | tail -n +2 | grep -c .) keys"

# ---------------------------------------------------------------- what one call returns
for count in 10 100 1000; do
  echo "=================== SCAN COUNT $count, the first 2000 calls"
  fresh "c$count"; walk 0 0 2000 COUNT "$count"; summary "$OUT.counts"
  echo "distribution of keys in a call (keys calls):"
  sort -n "$OUT.counts" | uniq -c | awk '{ print "  " $2 " " $1 }' | head -n 12
done

# ---------------------------------------------------------------- MATCH
for pattern in 'order:*' 'user:*' 'nothing:*'; do
  for count in 10 1000 100000; do
    echo "=================== SCAN MATCH $pattern COUNT $count, the whole database"
    reset
    a=$(now); n=$(redis-cli --scan --pattern "$pattern" --count "$count" | grep -c .); b=$(now)
    echo "keys returned: $n, client time: $(ms $a $b) ms"
    stat scan; lat scan
  done
done

for count in 10 1000; do
  for pattern in 'order:*' 'user:*'; do
    echo "=================== SCAN MATCH $pattern COUNT $count, the first 2000 calls"
    fresh "m"; walk 0 0 2000 MATCH "$pattern" COUNT "$count"; summary "$OUT.counts"
  done
done

# ---------------------------------------------------------------- TYPE
for count in 1000 100000; do
  echo "=================== SCAN TYPE hash COUNT $count, the whole database"
  reset; fresh "t$count"
  walk 0 0 0 TYPE hash COUNT "$count"
  summary "$OUT.counts"
  stat scan; lat scan
done

# ---------------------------------------------------------------- deletes during a scan
echo "=================== a scan with deletes in the middle (database 1)"
redis-cli -n 1 FLUSHDB >/dev/null
redis-cli -n 1 EVAL "for i = 1, 1000000 do redis.call('SET', 'k:' .. i, 1) end" 0 >/dev/null
while redis-cli DEBUG HTSTATS 1 | grep -q 'rehashing target'; do sleep 1; done
echo "before: dbsize $(redis-cli -n 1 DBSIZE)"; redis-cli DEBUG HTSTATS 1 | grep -E 'table size|elements'
fresh "shrink"; walk 1 0 500 COUNT 1000
echo "first half: $(summary "$OUT.counts"), cursor $CURSOR"
# Delete 950,000 keys. The keys k:1 to k:50000 stay for the whole scan.
redis-cli -n 1 EVAL "for i = 50001, 1000000 do redis.call('DEL', 'k:' .. i) end" 0 >/dev/null
echo "after the deletes, at once:"; redis-cli DEBUG HTSTATS 1 | grep -E 'Hash table|table size|elements'
s=0; while redis-cli DEBUG HTSTATS 1 | grep -q 'rehashing target'; do sleep 1; s=$((s + 1)); done
echo "the table finished shrinking after $s s:"; redis-cli DEBUG HTSTATS 1 | grep -E 'table size|elements'
walk 1 "$CURSOR" 0 COUNT 1000
echo "whole scan: $(summary "$OUT.counts")"
echo "the 50,000 keys that stayed, by how many times the scan returned them (times keys):"
awk -F: '$2 <= 50000' "$OUT.keys" | sort | uniq -c | awk '{ t[$1]++ } END { for (k in t) print "  " k " " t[k] }' | sort -n
echo "keys that stayed and the scan returned at least once: $(awk -F: '$2 <= 50000' "$OUT.keys" | sort -u | wc -l)"

# ---------------------------------------------------------------- inserts during a scan
echo "=================== a scan with inserts in the middle (database 2)"
redis-cli -n 2 FLUSHDB >/dev/null
redis-cli -n 2 EVAL "for i = 1, 100000 do redis.call('SET', 'k:' .. i, 1) end" 0 >/dev/null
while redis-cli DEBUG HTSTATS 2 | grep -q 'rehashing target'; do sleep 1; done
echo "before: dbsize $(redis-cli -n 2 DBSIZE)"; redis-cli DEBUG HTSTATS 2 | grep -E 'table size|elements'
fresh "grow"; walk 2 0 50 COUNT 1000
echo "first half: $(summary "$OUT.counts"), cursor $CURSOR"
redis-cli -n 2 EVAL "for i = 100001, 1000000 do redis.call('SET', 'k:' .. i, 1) end" 0 >/dev/null
echo "after the inserts, at once:"; redis-cli DEBUG HTSTATS 2 | grep -E 'Hash table|table size|elements'
walk 2 "$CURSOR" 0 COUNT 1000
echo "whole scan: $(summary "$OUT.counts")"
echo "the 100,000 keys from before the scan, by how many times the scan returned them (times keys):"
awk -F: '$2 <= 100000' "$OUT.keys" | sort | uniq -c | awk '{ t[$1]++ } END { for (k in t) print "  " k " " t[k] }' | sort -n
echo "keys from before the scan that it returned at least once: $(awk -F: '$2 <= 100000' "$OUT.keys" | sort -u | wc -l)"
echo "of the 900,000 keys added during the scan, it returned: $(awk -F: '$2 > 100000' "$OUT.keys" | sort -u | wc -l)"

# ---------------------------------------------------------------- a table with few keys
# 100,000 keys, then 83,000 deleted. 17,000 keys are just over one eighth of the 131,072 buckets,
# so the table keeps its size and most of its buckets are empty.
echo "=================== SCAN COUNT 10 with no filter on a table with few keys (database 4)"
redis-cli -n 4 FLUSHDB >/dev/null
redis-cli -n 4 EVAL "for i = 1, 100000 do redis.call('SET', 'k:' .. i, 1) end" 0 >/dev/null
while redis-cli DEBUG HTSTATS 4 | grep -q 'rehashing target'; do sleep 1; done
redis-cli -n 4 EVAL "for i = 17001, 100000 do redis.call('DEL', 'k:' .. i) end" 0 >/dev/null
while redis-cli DEBUG HTSTATS 4 | grep -q 'rehashing target'; do sleep 1; done
redis-cli DEBUG HTSTATS 4 | grep -E 'table size|elements'
fresh "sparse"; walk 4 0 0 COUNT 10; summary "$OUT.counts"
echo "calls that returned fewer than 10 keys: $(awk '$1 < 10' "$OUT.counts" | wc -l)"
echo "distribution of keys in a call (keys calls):"
sort -n "$OUT.counts" | uniq -c | awk '{ print "  " $2 " " $1 }'
echo "different keys returned: $(sort -u "$OUT.keys" | wc -l)"

# ---------------------------------------------------------------- HSCAN and COUNT
echo "=================== HSCAN COUNT 10 on a small hash and on a large hash (database 3)"
redis-cli -n 3 FLUSHDB >/dev/null
redis-cli -n 3 EVAL "for i = 1, 500 do redis.call('HSET', 'small', 'f' .. i, i) end for i = 1, 10000 do redis.call('HSET', 'large', 'f' .. i, i) end" 0 >/dev/null
for key in small large; do
  redis-cli -n 3 HSCAN "$key" 0 COUNT 10 > /tmp/reply
  echo "$key: $(redis-cli -n 3 HLEN "$key") fields, encoding $(redis-cli -n 3 OBJECT ENCODING "$key"), HSCAN 0 COUNT 10 returned cursor $(head -n 1 /tmp/reply) and $(( ($(wc -l < /tmp/reply) - 1) / 2 )) fields"
done
echo "hash-max-listpack-entries: $(redis-cli CONFIG GET hash-max-listpack-entries | tail -n 1)"

echo "hash-max-listpack-value: $(redis-cli CONFIG GET hash-max-listpack-value | tail -n 1)"
redis-cli -n 3 HSET wide f "$(printf '%065d' 0)" >/dev/null
echo "a hash with one field and a value of 65 characters: encoding $(redis-cli -n 3 OBJECT ENCODING wide)"

for db in 1 2 3 4; do redis-cli -n "$db" FLUSHDB >/dev/null; done
echo "=================== the whole run took $(( $(date +%s) - RUN_STARTED )) s"
EOF
