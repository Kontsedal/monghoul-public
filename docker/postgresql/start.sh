#!/usr/bin/env bash
# The PostgreSQL fixture's start. A bind mount from a Windows host gives the key file the wrong
# owner and mode, and the server refuses such a key. So this copies the certificates into the
# container with the owner and mode the server needs, then hands over to the image's own
# entrypoint with TLS on. The server still takes plain TCP: a test chooses TLS.
set -euo pipefail
install -d -o postgres -g postgres -m 0700 /etc/monghoul-tls
install -o postgres -g postgres -m 0644 /fixture-certs/server.crt /etc/monghoul-tls/server.crt
install -o postgres -g postgres -m 0600 /fixture-certs/server.key /etc/monghoul-tls/server.key
exec docker-entrypoint.sh postgres \
  -c ssl=on \
  -c ssl_cert_file=/etc/monghoul-tls/server.crt \
  -c ssl_key_file=/etc/monghoul-tls/server.key \
  -c max_connections=60 \
  -c "monghoul.seed_sha=${MONGHOUL_PG_SEED_SHA:-unset}"
