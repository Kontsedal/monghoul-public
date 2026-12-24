#!/bin/bash
# Healthy only when the set-up is complete AND each mongod holds keys for each of its providers.
# A ping alone passes before mongod has the keys, and a token then fails to verify.
test -f /tmp/mongod-ready || exit 1
for port in 27017 27018; do
  mongosh --port "$port" admin --quiet -u admin -p adminpass --eval "
    const file = '/tmp/oidc-providers-$port.json';
    const providers = JSON.parse(require('fs').readFileSync(file, 'utf8'));
    const keySets = db.adminCommand({ oidcListKeys: 1 }).keySets || {};
    for (const { issuer } of providers) {
      if (!keySets[issuer] || (keySets[issuer].keys || []).length === 0) quit(1);
    }
  " > /dev/null 2>&1 || exit 1
done
