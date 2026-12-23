#!/bin/bash

REALM="TEST.LOCAL"

# Configure krb5.conf
cat > /etc/krb5.conf << EOF
[libdefaults]
    default_realm = ${REALM}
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
    ${REALM} = {
        kdc = localhost:88
        admin_server = localhost:749
    }

[domain_realm]
    .test.local = ${REALM}
    test.local = ${REALM}
EOF

# Configure KDC
cat > /etc/krb5kdc/kdc.conf << EOF
[kdcdefaults]
    kdc_ports = 88
    kdc_tcp_ports = 88

[realms]
    ${REALM} = {
        kadmind_port = 749
        max_life = 24h 0m 0s
        max_renewable_life = 7d 0h 0m 0s
        master_key_type = aes256-cts
        supported_enctypes = aes256-cts:normal aes128-cts:normal
        acl_file = /etc/krb5kdc/kadm5.acl
        database_name = /var/lib/krb5kdc/principal
    }
EOF

# ACL
echo "*/admin@${REALM}    *" > /etc/krb5kdc/kadm5.acl

# Create KDC database
kdb5_util create -r ${REALM} -s -P masterpassword

# Start KDC and kadmind
krb5kdc
kadmind

# Create test user principal
kadmin.local -q "addprinc -pw testpass testuser@${REALM}"

# Create MongoDB service principal (hostname must match container hostname in docker-compose)
kadmin.local -q "addprinc -randkey mongodb/mongodb-kerberos@${REALM}"

# Export MongoDB service keytab to shared volume
kadmin.local -q "ktadd -k /keytabs/mongodb.keytab mongodb/mongodb-kerberos@${REALM}"

# Do NOT export testuser keytab — ktadd changes the key and invalidates the password.
# The testuser authenticates via password (kinit with password).

chmod 644 /keytabs/*.keytab

echo "KDC initialization complete"
touch /tmp/kdc-ready

# Keep running
tail -f /dev/null
