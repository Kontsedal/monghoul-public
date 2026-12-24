/**
 * The ClickHouse harness's checks: connect, settings, a streamed typed read, Stop, the writes and a
 * syntax error's position, through the app's ClickHouse adapters against a server the environment
 * names.
 *
 *   HARNESS_CLICKHOUSE_HOST               default 127.0.0.1
 *   HARNESS_CLICKHOUSE_PORT               default 28268 (the fixture's 26.8; its HTTPS port with HARNESS_CLICKHOUSE_CA)
 *   HARNESS_CLICKHOUSE_USER               required: the fixture's writer, `monghoul_writer`
 *   HARNESS_CLICKHOUSE_PASSWORD           required: its password
 *   HARNESS_CLICKHOUSE_READONLY_USER      required: the fixture's `readonly = 1` user, `monghoul_readonly`
 *   HARNESS_CLICKHOUSE_READONLY_PASSWORD  required: its password
 *   HARNESS_CLICKHOUSE_CA                 a CA file: every request then uses HTTPS and checks HARNESS_CLICKHOUSE_HOST
 *   HARNESS_CLICKHOUSE_OTHER_CA           with HARNESS_CLICKHOUSE_CA: a CA that signed nothing, which must be refused
 *   HARNESS_CLICKHOUSE_REQUIRED           1: a server that does not answer fails the run; else it skips
 *
 * The binary holds no default password, so the smoke's credential scan stays true for it. The
 * server needs the fixture's seed (`tests/fixtures/clickhouse/seed.sql`). The checks print no URL
 * and no password. Every write uses rows of its own (an ID range from the run's start time) and
 * removes them, so a seeded row never changes.
 */
import { readFileSync } from 'node:fs';
import {
  CLICKHOUSE_CODES,
  ClickhouseServerError,
  ClickhouseStreamError
} from '../../../src/sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  type ClickhouseEndpoint,
  ClickhouseTransportError,
  readText,
  sendChecked
} from '../../../src/sidecar/providers/clickhouse/client/clickhouseHttp';
import {
  type ClickhouseRowsItem,
  type ClickhouseToken,
  readRows
} from '../../../src/sidecar/providers/clickhouse/client/clickhouseRows';
import { parseSummary } from '../../../src/sidecar/providers/clickhouse/run/clickhouseSummary';

export type Check = (group: string, name: string, body: () => Promise<unknown>) => Promise<void>;

const DB = 'monghoul_ch_test';
const FORMAT = 'JSONCompactEachRowWithNamesAndTypes';

/** The read settings the app sends, for a user that may set them. */
export const READ_SETTINGS = {
  readonly: 2,
  max_execution_time: 30,
  output_format_json_quote_64bit_integers: 1,
  output_format_json_quote_decimals: 1,
  output_format_decimal_trailing_zeros: 1,
  output_format_json_quote_denormals: 1,
  cancel_http_readonly_queries_on_client_close: 1
} as const;

interface Settings {
  readonly writer: ClickhouseEndpoint;
  readonly readonly: ClickhouseEndpoint;
  readonly otherCa: ClickhouseEndpoint | null;
}

function settingsOf(env: Record<string, string | undefined>): Settings | string {
  const user = env['HARNESS_CLICKHOUSE_USER'];
  const password = env['HARNESS_CLICKHOUSE_PASSWORD'];
  const roUser = env['HARNESS_CLICKHOUSE_READONLY_USER'];
  const roPassword = env['HARNESS_CLICKHOUSE_READONLY_PASSWORD'];
  if (!user || !password || !roUser || !roPassword) {
    return 'HARNESS_CLICKHOUSE_USER, HARNESS_CLICKHOUSE_PASSWORD, HARNESS_CLICKHOUSE_READONLY_USER and HARNESS_CLICKHOUSE_READONLY_PASSWORD are not all set';
  }
  const host = env['HARNESS_CLICKHOUSE_HOST'] ?? '127.0.0.1';
  const ca = env['HARNESS_CLICKHOUSE_CA'];
  const otherCa = env['HARNESS_CLICKHOUSE_OTHER_CA'];
  const base: ClickhouseEndpoint = {
    protocol: ca ? 'https' : 'http',
    dialHost: host,
    port: Number(env['HARNESS_CLICKHOUSE_PORT'] ?? 28268),
    identityHost: host,
    username: user,
    password,
    caPem: ca ? readFileSync(ca, 'utf8') : null,
    connectTimeoutMs: 10_000
  };
  return {
    writer: base,
    readonly: { ...base, username: roUser, password: roPassword },
    otherCa: ca && otherCa ? { ...base, caPem: readFileSync(otherCa, 'utf8') } : null
  };
}

function expectEqual(actual: unknown, expected: unknown, what: string): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: ${JSON.stringify(actual)} is not ${JSON.stringify(expected)}`);
  }
}

async function rejection(body: () => Promise<unknown>): Promise<unknown> {
  try {
    await body();
  } catch (error) {
    return error;
  }
  throw new Error('it did not fail');
}

function serverCode(error: unknown): number | null {
  return error instanceof ClickhouseServerError ? error.code : null;
}

/** Runs a read and answers its head and rows (all of them). */
async function readAll(
  endpoint: ClickhouseEndpoint,
  query: string,
  options: { settings?: Record<string, string | number>; queryId?: string } = {}
): Promise<{ names: string[]; types: string[]; rows: ClickhouseToken[][] }> {
  const answer = await sendChecked(endpoint, {
    query: `${query} FORMAT ${FORMAT}`,
    database: DB,
    ...options
  });
  let names: string[] = [];
  let types: string[] = [];
  const rows: ClickhouseToken[][] = [];
  for await (const item of readRows(answer.body, answer.exceptionTag)) {
    if (item.kind === 'head') ({ names, types } = item);
    else rows.push(item.tokens);
  }
  return { names, types, rows };
}

/** One scalar of a single-row read, as text. */
async function scalar(endpoint: ClickhouseEndpoint, query: string): Promise<string> {
  const answer = await sendChecked(endpoint, { query: `${query} FORMAT TSVRaw`, database: DB });
  return (await readText(answer.body)).trim();
}

async function running(endpoint: ClickhouseEndpoint, queryId: string): Promise<number> {
  return Number(
    await scalar(endpoint, `SELECT count() FROM system.processes WHERE query_id = '${queryId}'`)
  );
}

async function until(test: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (await test()) return true;
    if (Date.now() > deadline) return false;
    await Bun.sleep(50);
  }
}

function tokenText(token: ClickhouseToken | undefined): string {
  if (!token) return '<none>';
  if (token.t === 'text' || token.t === 'number' || token.t === 'json') return token.text;
  if (token.t === 'bytes') return `bytes:${Buffer.from(token.bytes).toString('hex')}`;
  if (token.t === 'bool') return String(token.value);
  return 'null';
}

const runId = (): string =>
  `harness-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

/** Connect, TLS with a CA, the version, and the server's error text and code. */
async function connectChecks(check: Check, { writer, otherCa }: Settings): Promise<void> {
  await check('connect', 'connect and read the version, the user and the time zone', async () => {
    const { rows } = await readAll(writer, 'SELECT version(), currentUser(), timezone()');
    const [version, user, zone] = (rows[0] ?? []).map(tokenText);
    if (!version || !/^\d+\.\d+/.test(version)) throw new Error(`version ${version}`);
    expectEqual(user, writer.username, 'user');
    let refused: string | null = null;
    if (otherCa) {
      const error = await rejection(() => scalar(otherCa, 'SELECT 1'));
      if (!(error instanceof ClickhouseTransportError) || error.reason !== 'tls') {
        throw new Error(`a CA that signed nothing was not refused: ${String(error)}`);
      }
      refused = error.code;
    }
    return { version, zone, tls: writer.protocol === 'https', otherCaRefused: refused };
  });
  await check('connect', 'an error answers its code, its name and its message', async () => {
    const error = await rejection(() =>
      scalar(writer, 'SELECT * FROM monghoul_ch_test.no_such_table')
    );
    if (!(error instanceof ClickhouseServerError)) throw new Error(String(error));
    expectEqual(
      [error.code, error.codeName],
      [CLICKHOUSE_CODES.UNKNOWN_TABLE, 'UNKNOWN_TABLE'],
      'code'
    );
    if (!error.message.includes('no_such_table')) throw new Error(error.message);
    return error.code;
  });
}

/**
 * A read under readonly = 2 with URL settings, a write those settings refuse, and what a
 * readonly = 1 user may send.
 */
async function settingsChecks(check: Check, { writer, readonly: ro }: Settings): Promise<void> {
  await check(
    'settings',
    'a read runs under readonly = 2 with its settings in the URL',
    async () => {
      const { rows } = await readAll(
        writer,
        "SELECT getSetting('readonly'), getSetting('max_execution_time'), toDecimal32('1.10', 2)",
        { settings: READ_SETTINGS }
      );
      expectEqual(rows[0]?.map(tokenText), ['2', '30', '1.10'], 'settings and the decimal');
    }
  );
  await check('settings', 'the same settings refuse a write, and nothing changes', async () => {
    const name = `harness_refused_${Date.now()}`;
    // The check's error goes first: a failed cleanup after a failed check keeps the check's
    // error, which says what went wrong first.
    let failure: { error: unknown } | null = null;
    try {
      const error = await rejection(() =>
        sendChecked(writer, {
          query: `CREATE TABLE ${DB}.${name} (x UInt8) ENGINE = Memory`,
          settings: READ_SETTINGS
        })
      );
      expectEqual(serverCode(error), CLICKHOUSE_CODES.READONLY, 'code');
      expectEqual(await scalar(writer, `EXISTS TABLE ${DB}.${name}`), '0', 'the table exists');
    } catch (error) {
      failure = { error };
    }
    // A refusal that regressed leaves no table behind.
    try {
      await readText(
        (await sendChecked(writer, { query: `DROP TABLE IF EXISTS ${DB}.${name}` })).body
      );
    } catch (cleanup) {
      failure ??= { error: cleanup };
    }
    if (failure) throw failure.error;
  });
  await check(
    'settings',
    'a readonly = 1 user reads with no setting and is refused any setting',
    async () => {
      const { rows } = await readAll(
        ro,
        "SELECT getSetting('readonly'), toInt64(9007199254740993)"
      );
      expectEqual(rows[0]?.map(tokenText), ['1', '9007199254740993'], 'read with no setting');
      const refused: string[] = [];
      // The server takes a setting sent with the value the user already has (readonly = 1).
      const tries = { readonly: 2, max_execution_time: 30, output_format_json_quote_decimals: 1 };
      for (const [name, value] of Object.entries(tries)) {
        const error = await rejection(() =>
          sendChecked(ro, { query: 'SELECT 1', settings: { [name]: value } })
        );
        expectEqual(serverCode(error), CLICKHOUSE_CODES.READONLY, name);
        refused.push(name);
      }
      return refused;
    }
  );
}

/** A streamed typed read with exact values, the cap plus one row, and a read that fails late. */
async function streamChecks(
  check: Check,
  writer: ClickhouseEndpoint,
  env: Record<string, string | undefined>
): Promise<void> {
  await check(
    'stream',
    'a typed read keeps every value exact, and bytes that are not UTF-8',
    async () => {
      const { names, types, rows } = await readAll(
        writer,
        'SELECT id, i64, i256, u256, f32, f64, d76, s, fs, at64, doc, m FROM value_types ORDER BY id',
        { settings: READ_SETTINGS }
      );
      expectEqual(names.length, 12, 'columns');
      expectEqual(types[9], "DateTime64(3, 'Asia/Tokyo')", 'the DateTime64 type');
      const edge = rows[1]?.map(tokenText);
      expectEqual(
        edge,
        [
          '2',
          '-9223372036854775808',
          '-57896044618658097711785492504343953926634992332820282019728792003956564819968',
          '115792089237316195423570985008687907853269984665640564039457584007913129639935',
          'nan',
          'inf',
          '-12345678901234567890123456789012345678901234567890123456.12345678901234567890',
          'bytes:ff00c328',
          'bytes:00ff0102',
          '1970-01-01 09:00:00.000',
          '{"big":"18446744073709551615","s":"é"}',
          '{}'
        ],
        'the edge row'
      );
      return { rows: rows.length };
    }
  );
  await check('stream', 'a read stops at the cap plus one row and ends its request', async () => {
    const cap = 1000;
    const queryId = runId();
    const control = new AbortController();
    const answer = await sendChecked(writer, {
      query: `SELECT number, toString(number) FROM numbers(1000000000) FORMAT ${FORMAT}`,
      queryId,
      settings: READ_SETTINGS,
      signal: control.signal,
      headerTimeoutMs: 32_000
    });
    let rows = 0;
    for await (const item of readRows(
      answer.body,
      answer.exceptionTag
    ) as AsyncGenerator<ClickhouseRowsItem>) {
      if (item.kind !== 'row') continue;
      rows += 1;
      if (rows > cap) break;
    }
    control.abort();
    const ended = await until(async () => (await running(writer, queryId)) === 0, 5000);
    if (!ended) throw new Error('the read still runs on the server');
    expectEqual(rows, cap + 1, 'rows read');
  });

  await check(
    'stream',
    'a read that fails after its first rows ends as an error, never as a result',
    async () => {
      // Small blocks, so the first rows go out (HTTP 200) long before the failing block, and the
      // body ends with the exception block. With large blocks the server may still hold its
      // output when the error comes; it then answers 500 with the error text instead. The server
      // resets the connection after the block, and the reset can drop the block when the reader
      // is behind: the read then ends as a broken stream.
      const answer = await sendChecked(writer, {
        query: `SELECT number, repeat('x', 100) FROM numbers(3000000) WHERE throwIf(number = 2900000) = 0 SETTINGS max_block_size = 10000 FORMAT ${FORMAT}`,
        settings: READ_SETTINGS,
        headerTimeoutMs: 32_000
      });
      let rows = 0;
      const error = await rejection(async () => {
        for await (const item of readRows(answer.body, answer.exceptionTag)) {
          if (item.kind === 'row') rows += 1;
        }
      });
      if (rows === 0) throw new Error('no row came before the error');
      // The reply server always sends the block (`HARNESS_CLICKHOUSE_NEED_BLOCK=1`): a lost one fails there
      // a real server's reset may drop it.
      if (error instanceof ClickhouseStreamError) {
        if (env['HARNESS_CLICKHOUSE_NEED_BLOCK'] === '1')
          throw new Error('the exception block was lost');
        return { rowsBeforeTheError: rows, block: 'lost' };
      }
      if (!(error instanceof ClickhouseServerError)) throw new Error(String(error));
      expectEqual(
        [error.code, error.codeName],
        [395, 'FUNCTION_THROW_IF_VALUE_IS_NON_ZERO'],
        'the error'
      );
      return { rowsBeforeTheError: rows, block: 'read' };
    }
  );
}

/** Stop by KILL QUERY, a closed request, and a user that may not stop a query. */
async function stopChecks(check: Check, { writer, readonly: ro }: Settings): Promise<void> {
  await check(
    'stop',
    'KILL QUERY by query_id ends a sleeping read with QUERY_WAS_CANCELLED',
    async () => {
      const queryId = runId();
      const answer = sendChecked(writer, {
        query: `SELECT sleepEachRow(0.5), number FROM numbers(120) SETTINGS max_block_size = 1 FORMAT ${FORMAT}`,
        queryId,
        settings: READ_SETTINGS,
        headerTimeoutMs: 32_000
      });
      // The answer may fail before the case awaits it; the case reads the failure below.
      answer.catch(() => {});
      if (!(await until(async () => (await running(writer, queryId)) === 1, 5000))) {
        throw new Error('the read did not start');
      }
      const killed = await readAll(writer, `KILL QUERY WHERE query_id = '${queryId}' SYNC`);
      const status = killed.rows[0]?.map(tokenText)[0];
      const error = await rejection(async () => {
        const opened = await answer;
        for await (const _ of readRows(opened.body, opened.exceptionTag)) {
          // read to the end
        }
      });
      expectEqual(serverCode(error), CLICKHOUSE_CODES.QUERY_WAS_CANCELLED, 'the read');
      return { killStatus: status };
    }
  );
  await check('stop', 'a closed request ends a read on the server', async () => {
    const queryId = runId();
    const control = new AbortController();
    const answer = sendChecked(writer, {
      query: `SELECT sleepEachRow(0.5), number FROM numbers(120) SETTINGS max_block_size = 1 FORMAT ${FORMAT}`,
      queryId,
      settings: READ_SETTINGS,
      signal: control.signal,
      headerTimeoutMs: 32_000
    });
    answer.catch(() => {});
    if (!(await until(async () => (await running(writer, queryId)) === 1, 5000))) {
      throw new Error('the read did not start');
    }
    control.abort();
    await answer.catch(() => {});
    if (!(await until(async () => (await running(writer, queryId)) === 0, 5000))) {
      throw new Error('the read still runs on the server');
    }
  });
  await check('stop', 'a user that may not stop a query gets ACCESS_DENIED', async () => {
    const error = await rejection(() =>
      scalar(ro, "KILL QUERY WHERE query_id = 'harness-none' ASYNC")
    );
    expectEqual(serverCode(error), CLICKHOUSE_CODES.ACCESS_DENIED, 'code');
  });
}

/**
 * INSERT, a lightweight DELETE and a synced mutation, and their summaries. The writes are not
 * under readonly = 2. The three checks are one scenario, in order: the rows the INSERT writes are
 * the rows the mutation changes and the DELETE removes; the scenario's rows are removed at its
 * end, and a failed removal is a failed check.
 */
async function writeChecks(check: Check, writer: ClickhouseEndpoint): Promise<void> {
  const base = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const ids = [base, base + 1, base + 2];
  const count = () =>
    scalar(writer, `SELECT count() FROM write_target WHERE id IN (${ids.join(', ')})`);
  try {
    await check(
      'writes',
      'an INSERT reports its written rows, and its token stops a rerun',
      async () => {
        const token = runId();
        // The rerun sends other values, so only the token can stop it: the server would drop an
        // identical block by its hash alone.
        const insert = (note: string) =>
          sendChecked(writer, {
            query: `INSERT INTO write_target (id, note, qty) VALUES ${ids.map((id) => `(${id}, '${note}', 1)`).join(', ')}`,
            database: DB,
            settings: { insert_deduplication_token: token }
          });
        const first = parseSummary((await insert('harness')).summary);
        const second = parseSummary((await insert('harness-rerun')).summary);
        expectEqual(first?.writtenRows, '3', 'the first written rows');
        expectEqual(await count(), '3', 'rows after a rerun with the same token');
        expectEqual(
          await scalar(
            writer,
            `SELECT groupUniqArray(note) FROM write_target WHERE id IN (${ids.join(', ')})`
          ),
          "['harness']",
          'the notes after the rerun'
        );
        // The server's summary counts the rows of a block it dropped as a duplicate.
        expectEqual(second?.writtenRows, '3', "the rerun's summary");
        return { secondWrittenRows: second?.writtenRows ?? null };
      }
    );
    await check(
      'writes',
      'ALTER TABLE UPDATE with mutations_sync = 2 waits for the mutation',
      async () => {
        const answer = await sendChecked(writer, {
          query: `ALTER TABLE write_target UPDATE qty = qty + 41 WHERE id IN (${ids.join(', ')})`,
          database: DB,
          settings: { mutations_sync: 2 }
        });
        const summary = parseSummary(answer.summary);
        expectEqual(
          await scalar(
            writer,
            `SELECT groupUniqArray(qty) FROM write_target WHERE id IN (${ids.join(', ')})`
          ),
          '[42]',
          'qty after the mutation'
        );
        // A mutation's summary has no row count (the gate's finding).
        expectEqual(summary?.writtenRows, '0', "the mutation's summary");
        return { writtenRows: summary?.writtenRows ?? null };
      }
    );
    await check(
      'writes',
      'a lightweight DELETE removes the rows and reports no count',
      async () => {
        const answer = await sendChecked(writer, {
          query: `DELETE FROM write_target WHERE id IN (${ids.join(', ')})`,
          database: DB
        });
        expectEqual(await count(), '0', 'rows after the delete');
        const writtenRows = parseSummary(answer.summary)?.writtenRows ?? null;
        expectEqual(writtenRows, '0', "the delete's summary");
        return { writtenRows };
      }
    );
  } finally {
    try {
      const answer = await sendChecked(writer, {
        query: `ALTER TABLE write_target DELETE WHERE id IN (${ids.join(', ')})`,
        database: DB,
        settings: { mutations_sync: 2 }
      });
      await readText(answer.body);
    } catch (error) {
      await check('writes', 'remove the rows of the write scenario', async () => {
        throw error;
      });
    }
  }
}

/** A syntax error's position, a 1-based offset in UTF-8 bytes. */
async function parseChecks(check: Check, writer: ClickhouseEndpoint): Promise<void> {
  await check('parse', 'a syntax error answers its 1-based position in UTF-8 bytes', async () => {
    const error = await rejection(() => scalar(writer, "SELECT 'ééé', ("));
    if (!(error instanceof ClickhouseServerError)) throw new Error(String(error));
    expectEqual(
      [error.code, error.position],
      [CLICKHOUSE_CODES.SYNTAX_ERROR, 18],
      'code and position'
    );
    if (error.message.includes('Expected one of')) throw new Error('the message kept the list');
  });
}

export async function clickhouseChecks(
  check: Check,
  info: (line: string) => void,
  env: Record<string, string | undefined> = process.env
): Promise<void> {
  const settings = settingsOf(env);
  const required = env['HARNESS_CLICKHOUSE_REQUIRED'] === '1';
  if (typeof settings === 'string') {
    if (required)
      await check('connect', 'the server settings', async () =>
        Promise.reject(new Error(settings))
      );
    else info(`INFO the ClickHouse checks are skipped: ${settings}`);
    return;
  }
  const { writer } = settings;
  try {
    await scalar(writer, 'SELECT 1');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (required) {
      await check('connect', 'connect', async () => Promise.reject(new Error(message)));
      return;
    }
    info(`INFO the ClickHouse checks are skipped: the server does not answer (${message})`);
    return;
  }

  await connectChecks(check, settings);
  await settingsChecks(check, settings);
  await streamChecks(check, writer, env);
  await stopChecks(check, settings);
  await writeChecks(check, writer);
  await parseChecks(check, writer);
}
