import { afterAll, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { REPO_ROOT } from '@tests/helpers/repoRoot';
import { clickhouseChecks } from '../checks';
import { startReplyServer } from '../reply-server';

/**
 * The ClickHouse reply server: the harness's fifteen checks pass against it over HTTP and HTTPS,
 * as CI's Windows target runs them; a request it has no exact reply for fails, and its write table
 * behaves as the server's.
 */

const ROOT = REPO_ROOT;
const USERS = {
  HARNESS_CLICKHOUSE_USER: 'reply_writer',
  HARNESS_CLICKHOUSE_PASSWORD: 'monghoul-fixture-reply-writer',
  HARNESS_CLICKHOUSE_READONLY_USER: 'reply_readonly',
  HARNESS_CLICKHOUSE_READONLY_PASSWORD: 'monghoul-fixture-reply-readonly'
};
const server = startReplyServer(USERS, { port: 0 });
afterAll(() => server.stop());

async function run(env: Record<string, string>): Promise<{ pass: string[]; fail: string[] }> {
  const pass: string[] = [];
  const fail: string[] = [];
  await clickhouseChecks(
    async (group, name, body) => {
      try {
        await body();
        pass.push(`${group} ${name}`);
      } catch (error) {
        fail.push(`${group} ${name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    () => {},
    // The reply server always sends the exception block, so a lost one fails.
    { ...USERS, HARNESS_CLICKHOUSE_REQUIRED: '1', HARNESS_CLICKHOUSE_NEED_BLOCK: '1', ...env }
  );
  return { pass, fail };
}

let sent = 0;

/**
 * One request as the writer, with the query and the URL's parameters. It sends a query ID as the
 * transport does on every request, unless `noId`.
 */
async function send(
  query: string,
  params: Record<string, string> = {},
  noId = false
): Promise<Response> {
  const url = new URL(`http://127.0.0.1:${server.port}/`);
  if (!noId) url.searchParams.set('query_id', `harness-send-${++sent}`);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return fetch(url, {
    method: 'POST',
    body: query,
    headers: {
      'X-ClickHouse-User': USERS.HARNESS_CLICKHOUSE_USER,
      'X-ClickHouse-Key': USERS.HARNESS_CLICKHOUSE_PASSWORD
    }
  });
}

const DB = { database: 'monghoul_ch_test' };

describe('the ClickHouse reply server', () => {
  it('passes the fifteen checks over plain HTTP', async () => {
    const { pass, fail } = await run({ HARNESS_CLICKHOUSE_PORT: String(server.port) });
    expect(fail).toEqual([]);
    expect(pass).toHaveLength(15);
  }, 60_000);

  it('passes them over HTTPS with the fixture CA, and refuses a CA that signed nothing', async () => {
    const { pass, fail } = await run({
      HARNESS_CLICKHOUSE_PORT: String(server.tlsPort),
      HARNESS_CLICKHOUSE_HOST: 'localhost',
      HARNESS_CLICKHOUSE_CA: join(ROOT, 'docker/clickhouse/certs/ca.crt'),
      HARNESS_CLICKHOUSE_OTHER_CA: join(ROOT, 'docker/clickhouse/certs/other-ca.crt')
    });
    expect(fail).toEqual([]);
    expect(pass).toHaveLength(15);
  }, 60_000);

  it('answers 501 to a changed statement, a missing read setting and a wrong database', async () => {
    const changed = await send(
      'SELECT id, i64, i256, u256, f32, f64, d76, s, fs, at64, doc, m FROM value_types ORDER BY no_such_column FORMAT JSONCompactEachRowWithNamesAndTypes',
      { ...DB, readonly: '2' }
    );
    expect(changed.status).toBe(501);
    const partial = await send(
      'SELECT id, i64, i256, u256, f32, f64, d76, s, fs, at64, doc, m FROM value_types ORDER BY id FORMAT JSONCompactEachRowWithNamesAndTypes',
      { ...DB, readonly: '2' }
    );
    expect(partial.status).toBe(501);
    const elsewhere = await send('SELECT 1 FORMAT TSVRaw', { database: 'other' });
    expect(elsewhere.status).toBe(501);
    expect((await send('SELECT 2')).status).toBe(501);
  });

  it('answers 501 to an extra setting, a wrong value and a request with no query ID', async () => {
    // The count of settings must be exact.
    const extra = await send('SELECT 1 FORMAT TSVRaw', { ...DB, max_threads: '1' });
    expect(extra.status).toBe(501);
    // The transport sends a query ID on every request, so one with none is refused.
    const withoutId = await send('SELECT 1 FORMAT TSVRaw', DB, true);
    expect(withoutId.status).toBe(501);
    expect((await send('SELECT 1 FORMAT TSVRaw', DB)).status).toBe(200);
    const endless =
      'SELECT number, toString(number) FROM numbers(1000000000) FORMAT JSONCompactEachRowWithNamesAndTypes';
    const read = {
      readonly: '2',
      max_execution_time: '30',
      output_format_json_quote_64bit_integers: '1',
      output_format_json_quote_decimals: '1',
      output_format_decimal_trailing_zeros: '1',
      output_format_json_quote_denormals: '1',
      cancel_http_readonly_queries_on_client_close: '1'
    };
    // A read with no query ID is refused too.
    const noId = await send(endless, read, true);
    await noId.body?.cancel();
    expect(noId.status).toBe(501);
    // Each setting must have the value the rule names.
    const wrongValue = await send(endless, { ...read, readonly: '1', query_id: 'harness-m58' });
    await wrongValue.body?.cancel();
    expect(wrongValue.status).toBe(501);
    // The same request with the right values is the endless read.
    const right = await send(endless, { ...read, query_id: 'harness-m58-ok' });
    await right.body?.cancel();
    expect(right.status).toBe(200);
  });

  it('keeps duplicate rows, dedupes by the token only, and runs an unwaited mutation later', async () => {
    const values = (note: string) =>
      `INSERT INTO write_target (id, note, qty) VALUES (900001, '${note}', 1), (900002, '${note}', 1), (900003, '${note}', 1)`;
    const count = async () =>
      (
        await (
          await send(
            'SELECT count() FROM write_target WHERE id IN (900001, 900002, 900003) FORMAT TSVRaw',
            DB
          )
        ).text()
      ).trim();
    expect(
      (await send(values('a'), { ...DB, insert_deduplication_token: 'harness-x' })).status
    ).toBe(200);
    expect(
      (await send(values('b'), { ...DB, insert_deduplication_token: 'harness-y' })).status
    ).toBe(200);
    expect(await count()).toBe('6');
    expect(
      (await send(values('c'), { ...DB, insert_deduplication_token: 'harness-x' })).status
    ).toBe(200);
    expect(await count()).toBe('6');
    expect((await send(values('d'), DB)).status).toBe(501);
    await send(
      'ALTER TABLE write_target UPDATE qty = qty + 41 WHERE id IN (900001, 900002, 900003)',
      DB
    );
    const qty = await send(
      'SELECT groupUniqArray(qty) FROM write_target WHERE id IN (900001, 900002, 900003) FORMAT TSVRaw',
      DB
    );
    expect((await qty.text()).trim()).toBe('[1]');
    await send('ALTER TABLE write_target DELETE WHERE id IN (900001, 900002, 900003)', {
      ...DB,
      mutations_sync: '2'
    });
    expect(await count()).toBe('0');
  });

  it('answers 403 with code 516 to a wrong password', async () => {
    const wrong = await fetch(`http://127.0.0.1:${server.port}/`, {
      method: 'POST',
      body: 'SELECT 1 FORMAT TSVRaw',
      headers: { 'X-ClickHouse-User': USERS.HARNESS_CLICKHOUSE_USER, 'X-ClickHouse-Key': 'wrong' }
    });
    expect(wrong.status).toBe(403);
    expect(wrong.headers.get('X-ClickHouse-Exception-Code')).toBe('516');
  });
});
