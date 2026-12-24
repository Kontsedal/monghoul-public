#!/bin/bash

LDAP_HOST=${LDAP_HOST:-localhost}
LDAP_PORT=${LDAP_PORT:-389}

# Wait for LDAP server to be reachable
echo "Waiting for LDAP server at ${LDAP_HOST}:${LDAP_PORT}..."
until bash -c "echo > /dev/tcp/${LDAP_HOST}/${LDAP_PORT}" 2>/dev/null; do
  sleep 1
done
echo "LDAP server is reachable"

# Create MongoDB config file for LDAP
cat > /etc/mongod-ldap.conf << EOF
net:
  bindIp: "0.0.0.0"

security:
  ldap:
    transportSecurity: none
    servers: "${LDAP_HOST}:${LDAP_PORT}"
    userToDNMapping: '[{"match": "(.+)", "substitution": "uid={0},ou=People,dc=test,dc=local"}]'

setParameter:
  authenticationMechanisms: PLAIN,SCRAM-SHA-256
EOF

# Start mongod with LDAP config
mongod --config /etc/mongod-ldap.conf &
MONGOD_PID=$!

# Wait for mongod to be ready
echo "Waiting for mongod to start..."
until mongosh --eval "db.adminCommand('ping')" > /dev/null 2>&1; do
  sleep 1
done

echo "mongod is ready, creating LDAP external user..."

# Create external user for LDAP authorization
# The username must match the client-provided username (before ldapUserToDNMapping)
mongosh admin --eval "
  db.getSiblingDB('\$external').createUser({
    user: 'testuser',
    roles: [
      { role: 'readWrite', db: 'testdb' },
      { role: 'read', db: 'admin' }
    ]
  });
"

echo "LDAP setup complete"
touch /tmp/mongod-ready

wait $MONGOD_PID
