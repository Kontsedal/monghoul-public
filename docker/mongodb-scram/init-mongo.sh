#!/bin/bash

# Initialize MongoDB with additional SCRAM authentication users
# Note: 'testuser' is already created by MONGO_INITDB_ROOT_USERNAME/PASSWORD env vars

mongosh admin --eval "
  db.createUser({
    user: 'scram256user',
    pwd: 'scram256pass',
    roles: [{ role: 'readWrite', db: 'testdb' }],
    mechanisms: ['SCRAM-SHA-256']
  });
"

mongosh admin --eval "
  db.createUser({
    user: 'scram1user',
    pwd: 'scram1pass',
    roles: [{ role: 'readWrite', db: 'testdb' }],
    mechanisms: ['SCRAM-SHA-1']
  });
"

echo "SCRAM users created successfully"
