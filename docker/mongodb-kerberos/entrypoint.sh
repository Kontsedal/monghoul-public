#!/bin/bash

KDC_HOST=${KDC_HOST:-localhost}

# Configure Kerberos client
cat > /etc/krb5.conf << EOF
[libdefaults]
    default_realm = TEST.LOCAL
    dns_lookup_realm = false
    dns_lookup_kdc = false
    # Do NOT canonicalise the service host via reverse DNS. Default krb5 behaviour is
    # rdns = true, which turns 'mongodb-kerberos' into whatever PTR the network hands
    # back and then demands a principal for THAT name. Docker Desktop's embedded DNS
    # has no PTR for these containers so it falls through to the literal name and
    # works; a Linux bridge (every CI runner) answers with something else and GSSAPI
    # fails with a bare 'Authentication failed' after a perfectly good kinit.
    rdns = false
    ticket_lifetime = 24h
    renew_lifetime = 7d

[realms]
    TEST.LOCAL = {
        kdc = ${KDC_HOST}:88
        admin_server = ${KDC_HOST}:749
    }

[domain_realm]
    .test.local = TEST.LOCAL
    test.local = TEST.LOCAL
EOF

# Set keytab path for mongod
export KRB5_KTNAME=/keytabs/mongodb.keytab

# Wait for keytab to be available
echo "Waiting for keytab file..."
until [ -f /keytabs/mongodb.keytab ]; do
  sleep 1
done

echo "Keytab found, starting mongod..."

# Start mongod with GSSAPI authentication
mongod --bind_ip_all \
  --setParameter authenticationMechanisms=GSSAPI,SCRAM-SHA-256 \
  --setParameter "saslServiceName=mongodb" \
  --setParameter "saslHostName=mongodb-kerberos" &
MONGOD_PID=$!

# Wait for mongod to be ready
echo "Waiting for mongod to start..."
until mongosh --eval "db.adminCommand('ping')" > /dev/null 2>&1; do
  sleep 1
done

echo "mongod is ready, creating Kerberos user..."

# Create external user for Kerberos authentication
mongosh admin --eval "
  db.getSiblingDB('\$external').createUser({
    user: 'testuser@TEST.LOCAL',
    roles: [
      { role: 'readWrite', db: 'testdb' },
      { role: 'read', db: 'admin' }
    ]
  });
"

echo "Kerberos MongoDB setup complete"
touch /tmp/mongod-ready

wait $MONGOD_PID
