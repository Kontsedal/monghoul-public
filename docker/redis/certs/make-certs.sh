#!/usr/bin/env bash
# Makes the Redis fixture's test certificates. Test-only: no file here ships in the app. Run it
# from this folder; it overwrites the files it makes.
#
#   ca.crt         the fixture CA; the tests trust it
#   server.crt     the servers' certificate, signed by ca.crt, for localhost, 127.0.0.1, ::1 and
#   server.key     the compose service names redis74, redis8 and valkey8
#   client.crt     a client certificate signed by ca.crt, for the mutual TLS case on redis8
#   client.key
#   other-ca.crt   a second CA that signed nothing here: a client that trusts only it must refuse
#
# The CA keys are not kept. Re-run the script to make a new set; commit all the files together.
set -euo pipefail
cd "$(dirname "$0")"
work=".work"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
days=36500
ca_ext=(-addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign")
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days "$days" -sha256 "${ca_ext[@]}" \
  -keyout "$work/ca.key" -out ca.crt -subj "/CN=Monghoul Redis fixture CA"
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days "$days" -sha256 "${ca_ext[@]}" \
  -keyout "$work/other-ca.key" -out other-ca.crt -subj "/CN=Monghoul Redis fixture other CA"
MSYS_NO_PATHCONV=1 openssl req -newkey rsa:2048 -nodes -sha256 -keyout server.key \
  -out "$work/server.csr" -subj "/CN=localhost"
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1,DNS:redis74,DNS:redis8,DNS:valkey8\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\nbasicConstraints=critical,CA:FALSE\n' > "$work/server.cnf"
MSYS_NO_PATHCONV=1 openssl x509 -req -in "$work/server.csr" -CA ca.crt -CAkey "$work/ca.key" \
  -CAcreateserial -days "$days" -sha256 -extfile "$work/server.cnf" -out server.crt
MSYS_NO_PATHCONV=1 openssl req -newkey rsa:2048 -nodes -sha256 -keyout client.key \
  -out "$work/client.csr" -subj "/CN=monghoul-fixture-client"
printf 'extendedKeyUsage=clientAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\nbasicConstraints=critical,CA:FALSE\n' > "$work/client.cnf"
MSYS_NO_PATHCONV=1 openssl x509 -req -in "$work/client.csr" -CA ca.crt -CAkey "$work/ca.key" \
  -CAcreateserial -days "$days" -sha256 -extfile "$work/client.cnf" -out client.crt
rm -f ca.srl
# The servers run as the redis or valkey user, which must read the key.
chmod 644 server.key client.key
