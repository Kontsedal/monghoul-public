# Redis KEYS against SCAN, and what COUNT does

How long one `KEYS` call holds a Redis server with 10,000,000 keys, and what the same walk costs
as `SCAN` calls with `COUNT` from 10 to 100,000: the calls, the server time, the longest call and
the longest wait of a second client. It also measures what `MATCH` and `TYPE` change, what a scan
returns when keys are deleted or added in the middle of it, what a call returns on a table with
few keys, and what `COUNT` does in `HSCAN`.

The accompanying write-up is at https://monghoul.com/blog/redis-keys-vs-scan-measured/. It does not
publish a number these scripts have not produced.

## Running it

The scripts need Docker and a POSIX shell. They talk to the server through `docker exec`, so no
port and no client on the host are necessary.

```bash
docker run -d --name redis-scan redis:8.10.3 \
  redis-server --save "" --appendonly no --enable-debug-command local

sh setup.sh > results/setup-10m.txt 2>&1
sh run.sh > results/run-10m.txt 2>&1
```

The server writes nothing to disk. `--enable-debug-command local` allows `DEBUG HTSTATS`, which
prints the size of the hash table that holds the keys. No measurement needs it. The scripts use it
to print the table and to wait for the end of a rehash.

`setup.sh` empties the server and loads database 0, which takes about 1 GB of memory. Then it
waits until the server has finished the last growth of the hash table. It prints both times: 13
seconds and 196 seconds in the published run.

| Keys | Share | Type |
|---|---|---|
| `session:<n>` | 98.9% | a string with a 32 character value |
| `user:<n>` | 1.0% | a hash with three fields |
| `order:<n>` | 0.1% | a string |

`run.sh` reads database 0. It empties databases 1 to 4 and uses them for the four tests that
write. Its last line prints how long it took, which is 538 seconds in the published run. Most of
that is the four full scans with `COUNT 10`.

Two variables change the target: `CONTAINER` (default `redis-scan`), and for `setup.sh` also
`KEYS` (default `10000000`).

## What it measures

| Section of the output | What it is |
|---|---|
| `KEYS <pattern>` | One call for `*`, `order:*` and a pattern with no match |
| `SCAN, every key, COUNT <n>` | `redis-cli --scan --count <n>` to the end, for five values of `COUNT` |
| `SCAN COUNT <n>, the first 2000 calls` | How many keys each call returned |
| `SCAN MATCH <pattern> COUNT <n>` | The full scan with a pattern that matches 0.1%, 1% and no key |
| `SCAN TYPE hash COUNT <n>` | The full scan with a type filter |
| `a scan with deletes in the middle` | 1,000,000 keys, 500 calls, then 950,000 keys deleted, then the rest of the scan |
| `a scan with inserts in the middle` | 100,000 keys, 50 calls, then 900,000 keys added, then the rest of the scan |
| `a table with few keys` | 100,000 keys cut to 17,000 in 131,072 buckets, then a full scan with `COUNT 10` |
| `HSCAN COUNT 10` | One call on a hash of 500 fields and on a hash of 10,000 fields, and the encoding of a hash with one value of 65 characters |

Where each number comes from:

- **Calls and server time**: `INFO commandstats` after `CONFIG RESETSTAT`. The `usec` field is the
  time the server spent inside the command.
- **The median, the 99th percentile and the longest call**: `INFO latencystats`, with
  `latency-tracking-info-percentiles` set to `50 99 100`.
- **Client time**: the clock around the `redis-cli` process, which includes the replies.
- **The longest PING wait**: a second client sends `PING` in a loop for the length of the test and
  keeps its longest wait. Each `PING` is a new `redis-cli` process, so the figure for an idle
  server, which the output prints first, is the cost of that process.

The tests that follow the cursor by hand, which are the `first 2000 calls` sections, the `TYPE`
scans, the two scans with writes in the middle and the scan of the table with few keys, start one `redis-cli` process for each call.
Their client time says nothing about `SCAN`, so the script does not print it.

## The published results

`results/` holds the output the write-up's numbers come from: Redis 8.10.3 in Docker on a Windows
desktop with a Ryzen 7 9800X3D, on 16 December 2026.

| File | What it is |
|---|---|
| `setup-10m.txt` | The load time, the key counts, the memory and the hash table after the load |
| `run-10m.txt` | Every section of `run.sh`. The write-up's numbers come from this file |
| `run-10m-second.txt` | The same script run a second time on the same server, to show how much the times move |

Each time is from one run of a command and not a median. The counts of keys in the tests on
database 0 are the same on every run. The counts of calls can move a little from one start of the
server to the next. The times depend on the machine, and the longest call of a scan moves the most
between two runs. The two scans with writes in the middle can return a different count of keys
twice, because that depends on where the cursor stands when the table changes size.
