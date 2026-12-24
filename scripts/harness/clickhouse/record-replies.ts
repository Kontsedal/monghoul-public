/**
 * Records the reply server's typed read from the ClickHouse fixture: the exact body bytes of the
 * harness's `value_types` read on 26.8, with the read settings, as base64 in
 * `tests/fixtures/clickhouse/value-types-reply.b64`. Run it again when the seed's value types or
 * the harness's read change.
 *
 *   bun run test:clickhouse:up && bun run scripts/harness/clickhouse/record-replies.ts
 */
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sendChecked } from '../../../src/sidecar/providers/clickhouse/client/clickhouseHttp';
import { CH_FIXTURE_USERS, CH_SERVERS } from '../../../tests/helpers/servers/clickhouseFixture';
import { READ_SETTINGS } from './checks';

const ROOT = resolve(import.meta.dir, '../../..');
const answer = await sendChecked(
  {
    protocol: 'http',
    dialHost: '127.0.0.1',
    port: CH_SERVERS.ch268.port,
    identityHost: '127.0.0.1',
    username: CH_FIXTURE_USERS.writer.user,
    password: CH_FIXTURE_USERS.writer.password,
    caPem: null,
    connectTimeoutMs: 5000
  },
  {
    query:
      'SELECT id, i64, i256, u256, f32, f64, d76, s, fs, at64, doc, m FROM value_types ORDER BY id FORMAT JSONCompactEachRowWithNamesAndTypes',
    database: 'monghoul_ch_test',
    settings: READ_SETTINGS
  }
);
const reader = answer.body.getReader();
const parts: Uint8Array[] = [];
for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  parts.push(value);
}
const bytes = Buffer.concat(parts);
writeFileSync(
  join(ROOT, 'tests/fixtures/clickhouse/value-types-reply.b64'),
  `${bytes.toString('base64')}\n`
);
console.log(`recorded ${bytes.byteLength} bytes`);
