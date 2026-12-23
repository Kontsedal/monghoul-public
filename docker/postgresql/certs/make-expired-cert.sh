#!/usr/bin/env bash
# Makes the expired certificate of the PostgreSQL TLS case. Test-only: no file here ships in the
# app. Run it from this folder; it overwrites the files it makes.
#
#   expired-ca.crt   a CA of its own, which the case trusts, so only the expiry fails
#   expired.crt      a server certificate for localhost and 127.0.0.1, valid in 2020 only
#   expired.key      its key
#
# It needs OpenSSL 3.4 or later (`-not_before` and `-not_after`). The CA key is not kept.
set -euo pipefail
cd "$(dirname "$0")"
work=".work-expired"
mkdir -p "$work"
trap 'rm -rf "$work"' EXIT
MSYS_NO_PATHCONV=1 openssl req -x509 -newkey rsa:2048 -nodes -days 36500 -sha256 \
  -addext "basicConstraints=critical,CA:TRUE" -addext "keyUsage=critical,keyCertSign,cRLSign" \
  -keyout "$work/ca.key" -out expired-ca.crt -subj "/CN=Monghoul PostgreSQL expired-case CA"
MSYS_NO_PATHCONV=1 openssl req -newkey rsa:2048 -nodes -sha256 -keyout expired.key \
  -out "$work/server.csr" -subj "/CN=localhost"
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nkeyUsage=critical,digitalSignature,keyEncipherment\nbasicConstraints=critical,CA:FALSE\n' > "$work/ext.cnf"
MSYS_NO_PATHCONV=1 openssl x509 -req -in "$work/server.csr" -CA expired-ca.crt -CAkey "$work/ca.key" \
  -CAcreateserial -not_before 20200101000000Z -not_after 20210101000000Z -sha256 \
  -extfile "$work/ext.cnf" -out expired.crt
rm -f expired-ca.srl
