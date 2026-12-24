#!/bin/bash

# Port for mongod to listen on (default: 27017)
MONGO_PORT=${RS_HOST_PORT:-27017}

# Start mongod with replica set in background on the specified port
mongod --bind_ip_all --replSet testrs --port "$MONGO_PORT" &
MONGOD_PID=$!

# Wait for mongod to be ready
echo "Waiting for mongod to start on port $MONGO_PORT..."
until mongosh --port "$MONGO_PORT" --eval "db.adminCommand('ping')" > /dev/null 2>&1; do
  sleep 1
done

echo "mongod is ready, initializing replica set..."

# Initialize replica set — member host matches the port mongod is listening on
mongosh --port "$MONGO_PORT" --eval "
  rs.initiate({
    _id: 'testrs',
    members: [{ _id: 0, host: 'localhost:${MONGO_PORT}' }]
  });
"

# Wait for primary election
echo "Waiting for primary election..."
until mongosh --port "$MONGO_PORT" --eval "rs.status().myState" 2>/dev/null | grep -q "1"; do
  sleep 1
done

# Create test user
mongosh --port "$MONGO_PORT" admin --eval "
  db.createUser({
    user: 'repluser',
    pwd: 'replpass',
    roles: [{ role: 'root', db: 'admin' }]
  });
"

echo "Replica set initialized successfully"

# Write sentinel so healthcheck knows we're fully ready
touch /tmp/rs-ready

# Keep mongod running in foreground
wait $MONGOD_PID
