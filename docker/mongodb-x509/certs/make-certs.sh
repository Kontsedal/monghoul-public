#!/usr/bin/env bash
# Signs the MongoDB X.509 fixture's test certificates again. Test-only: no file here ships in the
# app. Run it from this folder; it overwrites the files it makes.
#
#   ca.crt       the fixture CA, CN=TestCA; the tests trust it
#   server.crt   the server's certificate, CN=mongodb, signed by ca.crt
#   server.pem   server.crt and server.key in one file, for mongod
#   client.crt   the client certificate, CN=testuser, signed by ca.crt; the login user of the tests
#   client.pem   client.crt and client.key in one file, for the driver
#
# The script keeps the three keys and the two requests, so the subjects and the keys stay the same.
# The certificates last 100 years, because mongod refuses to start with an expired one.
set -euo pipefail
cd "$(dirname "$0")"
days=36500
MSYS_NO_PATHCONV=1 openssl req -x509 -new -key ca.key -days "$days" -sha256 \
  -addext "basicConstraints=critical,CA:TRUE" -out ca.crt -subj "/CN=TestCA"
for name in server client; do
  openssl x509 -req -in "$name.csr" -CA ca.crt -CAkey ca.key -CAcreateserial \
    -days "$days" -sha256 -out "$name.crt"
  cat "$name.crt" "$name.key" > "$name.pem"
done
rm -f ca.srl
