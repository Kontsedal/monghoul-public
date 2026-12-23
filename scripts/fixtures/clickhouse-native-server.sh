#!/usr/bin/env bash
# Starts a native ClickHouse server with the fixture's seed, for CI's macOS ClickHouse
# harness targets, because the macOS runners have no Docker. It downloads the pinned 26.8 binary
# from the ClickHouse release, starts it on 127.0.0.1:8123 with its data in the work folder, and
# loads the seed as the local `default` user (no password, loopback only, access management on).
# Plain HTTP only: the TLS checks run on Linux against the Docker fixture.
#
#   bash scripts/fixtures/clickhouse-native-server.sh <work folder> <seed.sql>
#
# On Linux x86_64 it takes the binary from the release's common-static archive, so the script can
# be checked in a container on a developer's machine.
set -euo pipefail
version=26.8.34.13
work="$1"
seed="$(cd "$(dirname "$2")" && pwd)/$(basename "$2")"
mkdir -p "$work"
cd "$work"
base="https://github.com/ClickHouse/ClickHouse/releases/download/v${version}-lts"
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) curl -fsSL --retry 3 -o clickhouse "$base/clickhouse-macos-aarch64" ;;
  Darwin-x86_64) curl -fsSL --retry 3 -o clickhouse "$base/clickhouse-macos" ;;
  Linux-x86_64)
    curl -fsSL --retry 3 "$base/clickhouse-common-static-${version}-amd64.tgz" \
      | tar -xz --strip-components=3 --wildcards '*/usr/bin/clickhouse'
    ;;
  *) echo "clickhouse-native-server: no binary for $(uname -s)-$(uname -m)" >&2; exit 1 ;;
esac
chmod +x clickhouse
cat > config.xml <<'XML'
<clickhouse>
  <http_port>8123</http_port>
  <tcp_port>9000</tcp_port>
  <listen_host>127.0.0.1</listen_host>
  <path>./data/</path>
  <tmp_path>./tmp/</tmp_path>
  <user_files_path>./user_files/</user_files_path>
  <format_schema_path>./format_schemas/</format_schema_path>
  <user_directories>
    <users_xml><path>users.xml</path></users_xml>
    <local_directory><path>./access/</path></local_directory>
  </user_directories>
  <logger><level>warning</level><log>./server.log</log><errorlog>./server.err.log</errorlog></logger>
  <mark_cache_size>268435456</mark_cache_size>
</clickhouse>
XML
cat > users.xml <<'XML'
<clickhouse>
  <profiles><default /></profiles>
  <quotas><default /></quotas>
  <users>
    <default>
      <password />
      <networks><ip>127.0.0.1</ip><ip>::1</ip></networks>
      <profile>default</profile>
      <quota>default</quota>
      <access_management>1</access_management>
      <named_collection_control>1</named_collection_control>
    </default>
  </users>
</clickhouse>
XML
./clickhouse server --config-file=config.xml > server.out 2>&1 &
for _ in $(seq 1 120); do
  if curl -fs http://127.0.0.1:8123/ping > /dev/null; then break; fi
  sleep 1
done
curl -fs http://127.0.0.1:8123/ping > /dev/null || { cat server.out server.err.log 2>/dev/null; exit 1; }
./clickhouse client --host 127.0.0.1 --port 9000 --multiquery < "$seed"
echo "clickhouse-native-server: $(./clickhouse client --host 127.0.0.1 --port 9000 -q 'SELECT version()') is up on 127.0.0.1:8123"
