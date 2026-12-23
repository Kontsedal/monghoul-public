#!/bin/bash
# MongoDB Enterprise with MONGODB-OIDC, for the OIDC tests. Two mongod processes run here:
#
#   27017  trusts the issuer http://localhost:28090/monghoul        (tokens last 1 hour)
#   27018  trusts the issuer http://localhost:28090/monghoul-short  (tokens last 15 seconds)
#
# Each mongod has one provider, so a client needs no user name to choose it. With two providers
# for human sign-in, mongod refuses a client that sends no user name. The 15-second server is
# for the refresh tests.
#
# The identity provider runs in this container's network namespace (see docker/docker-compose.test.yml),
# so mongod and a browser on the host both reach it at http://localhost:28090. The issuer in a
# token is built from the host name the client used, and it must equal the issuer mongod trusts.

# OIDC_PROVIDERS and OIDC_PROVIDERS_SHORT replace the provider lists, for an experiment.
OIDC_PROVIDERS=${OIDC_PROVIDERS:-$(cat /etc/mongod-oidc/providers.json)}
OIDC_PROVIDERS_SHORT=${OIDC_PROVIDERS_SHORT:-$(cat /etc/mongod-oidc/providers-short.json)}
# One line each, because mongod reads the parameter as one JSON value.
OIDC_PROVIDERS=$(echo "$OIDC_PROVIDERS" | tr -d '\n')
OIDC_PROVIDERS_SHORT=$(echo "$OIDC_PROVIDERS_SHORT" | tr -d '\n')
# healthcheck.sh reads the lists to know which issuers must have keys.
echo "$OIDC_PROVIDERS" > /tmp/oidc-providers-27017.json
echo "$OIDC_PROVIDERS_SHORT" > /tmp/oidc-providers-27018.json

# mongod fetches the keys of each provider when it starts. Wait for the provider first.
IDP_URL=http://localhost:28090/monghoul
echo "Waiting for the identity provider at ${IDP_URL}..."
until curl -sf -o /dev/null "${IDP_URL}/.well-known/openid-configuration"; do
  sleep 1
done
echo "The identity provider answers"

PIDS=()

# start_mongod <port> <dbpath> <providers JSON>
# enableTestCommands lets an issuer use http, and it turns on oidcListKeys for the healthcheck.
# Without it mongod requires an https issuer.
start_mongod() {
  mkdir -p "$2"
  mongod --bind_ip_all --auth --port "$1" --dbpath "$2" \
    --setParameter enableTestCommands=1 \
    --setParameter authenticationMechanisms=SCRAM-SHA-256,MONGODB-OIDC \
    --setParameter "oidcIdentityProviders=$3" &
  PIDS+=($!)
}

# The localhost exception lets the first user in. The tests use this user for set-up and clean-up.
# The role named <authNamePrefix>/<group> gives a group its rights. The group "no-role" has no
# role, so its user signs in and can do nothing.
set_up() {
  echo "Waiting for mongod on port $1..."
  until mongosh --port "$1" --quiet --eval "db.adminCommand('ping')" > /dev/null 2>&1; do
    sleep 1
  done
  mongosh --port "$1" admin --quiet --eval "
    db.createUser({ user: 'admin', pwd: 'adminpass', roles: ['root'] });
    db.auth('admin', 'adminpass');
    db.createRole({
      role: 'monghoul/readwrite',
      privileges: [],
      roles: [{ role: 'readWrite', db: 'oidctest' }]
    });
    db.getSiblingDB('oidctest').seed.insertOne({ _id: 'seed', note: 'made by entrypoint.sh' });
  " || exit 1
}

start_mongod 27017 /data/db "$OIDC_PROVIDERS"
start_mongod 27018 /data/db-short "$OIDC_PROVIDERS_SHORT"
set_up 27017
set_up 27018

echo "OIDC MongoDB setup complete"
touch /tmp/mongod-ready

# Stop the container when either mongod stops.
wait -n "${PIDS[@]}"
