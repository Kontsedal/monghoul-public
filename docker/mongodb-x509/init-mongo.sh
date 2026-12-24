#!/bin/bash

# Initialize MongoDB with X.509 authentication
# X.509 users must be created in the $external database (no password needed)
mongosh --eval "
  db.getSiblingDB('\$external').createUser({
    user: 'CN=testuser',
    roles: [{ role: 'readWrite', db: 'testdb' }, { role: 'userAdminAnyDatabase', db: 'admin' }]
  });
"

echo "X.509 users created successfully"
