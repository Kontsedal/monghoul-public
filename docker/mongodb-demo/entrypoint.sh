#!/bin/bash
#
# The demo instance, as a single-node replica set.
#
# ## Why a replica set and not a plain mongod
#
# The cluster monitor reads `replSetGetStatus`. Pointed at a standalone it has no replication state
# to report: no set, no members, no lag, so the panels render empty. A single-node set gives the
# demo instance real replication state, so one cluster can be both the thing the demo videos query
# and the thing they monitor.
#
# ## Why mongod listens on the PUBLISHED port rather than 27017
#
# `rs.initiate` records a member host, and every client re-connects to the host it is told about.
# With the usual `27099:27017` mapping the set would advertise `localhost:27017`, which is a
# different server on the host, so a driver doing ordinary replica-set discovery would connect to
# the seed, be handed an address that is not this container, and fail. The alternatives are
# `directConnection=true` on every URI, or this: listen on 27099 inside the container and publish
# it unchanged, so the advertised address means the same thing on both sides of the boundary.
#
# ## No user is created
#
# The test replica's entrypoint makes `repluser` because its suites exercise authentication. Nothing
# here does, `mongod` runs without `--auth` in both, and the demo URI carries no credentials.
set -euo pipefail

PORT="${RS_PORT:-27099}"
SET_NAME="${RS_NAME:-demors}"

mongod --bind_ip_all --replSet "$SET_NAME" --port "$PORT" &
MONGOD_PID=$!

echo "waiting for mongod on $PORT…"
until mongosh --port "$PORT" --eval "db.adminCommand('ping')" > /dev/null 2>&1; do
  sleep 1
done

# Idempotent: a restarted container already has its config in the data volume, and re-initiating an
# initiated set is an error rather than a no-op.
if mongosh --port "$PORT" --quiet --eval "rs.status().ok" > /dev/null 2>&1; then
  echo "replica set already initiated"
else
  echo "initiating $SET_NAME…"
  mongosh --port "$PORT" --eval "
    rs.initiate({
      _id: '$SET_NAME',
      members: [{ _id: 0, host: 'localhost:$PORT' }]
    });
  "
fi

echo "waiting for primary election…"
until mongosh --port "$PORT" --quiet --eval "rs.status().myState" 2>/dev/null | grep -q "^1$"; do
  sleep 1
done

echo "replica set ready"

# The healthcheck waits for this, so nothing reads the instance before it can elect a primary and
# accept writes. A plain `ping` answers long before that.
touch /tmp/rs-ready

wait $MONGOD_PID
