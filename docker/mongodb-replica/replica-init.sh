#!/bin/bash

# Initialize single-node replica set
mongosh --eval "
  rs.initiate({
    _id: 'testrs',
    members: [
      { _id: 0, host: 'localhost:27017' }
    ]
  });
"

# Wait for replica set to elect primary
sleep 5

# Create test user
mongosh admin --eval "
  db.createUser({
    user: 'repluser',
    pwd: 'replpass',
    roles: [{ role: 'root', db: 'admin' }]
  });
"

echo "Replica set initialized successfully"
