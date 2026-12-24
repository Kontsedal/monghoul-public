import { describe, expect, it, spyOn } from 'bun:test';
import {
  CLICKHOUSE_EXPLAIN_PREFIX,
  CLICKHOUSE_LEGACY_EXPLAIN_PREFIX
} from '@shared/providers/clickhouse/clickhousePlan';
import { SQL_MAX_COLUMNS } from '@shared/providers/sql/sqlLimits';
import { tabularOf } from '@shared/providers/sql/sqlResult';
import type {
  ClickhouseLease,
  ClickhouseTarget
} from '@sidecar/providers/clickhouse/client/clickhouseContexts';
import { ClickhouseServerError } from '@sidecar/providers/clickhouse/client/clickhouseErrors';
import {
  type ClickhouseAnswer,
  type ClickhouseRequestInput,
  ClickhouseTransportError
} from '@sidecar/providers/clickhouse/client/clickhouseHttp';
import { CLICKHOUSE_KILL_TIMEOUT_MS } from '@sidecar/providers/clickhouse/client/clickhouseKill';
import {
  CAPTURE_SETTINGS,
  CLICKHOUSE_READ_FORMAT,
  type ClickhouseReadRun,
  ClickhouseReads,
  clickhouseProviderError,
  constrainedQuoteNotice,
  constrainedSetting,
  constrainedValuesNotice,
  FORMAT_MISMATCH_TEXT,
  JSON_BYTES_NOTICE,
  NESTED_BYTES_NOTICE,
  openReadAnswer,
  READONLY_VALUES_NOTICE,
  readSettings,
  utf16OfBytePosition
} from '@sidecar/providers/clickhouse/run/clickhouseReads';
import { categoryOf, clickhouseCellText } from '@sidecar/providers/clickhouse/run/clickhouseResult';
import { StaleProfileRevisionError } from '@sidecar/providers/providerUnavailable';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import {
  neutralColumnSchemaOf,
  sqlResultSchemaOf
} from '@sidecar/providers/sql/run/sqlResultSchema';
import { rejection } from '@tests/helpers/rejection';
import z from 'zod';

/**
 * ClickHouse's read executor: one request per run with the operation ID, the database and the
 * settings; the cap plus one row; the byte budget; the server's errors with their number and
 * position; the stop and the time limit.
 */

const enc = new TextEncoder();
const TAG = 'abcdefghijklmnop';

const TARGET = {
  connectionId: 'ch1',
  revision: 3,
  config: { queryTimeoutMs: 30_000, accessMode: 'read-write' },
  password: 'secret'
} as unknown as ClickhouseTarget;

/** A body that counts the chunks a reader pulled and whether it was cancelled. */
function body(lines: Array<string | Uint8Array>) {
  const state = { pulled: 0, cancelled: false };
  let i = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (i >= lines.length) {
        controller.close();
        return;
      }
      state.pulled++;
      const line = lines[i++]!;
      controller.enqueue(typeof line === 'string' ? enc.encode(line) : line);
    },
    cancel() {
      state.cancelled = true;
    }
  });
  return { stream, state };
}

function answerOf(
  lines: Array<string | Uint8Array>,
  fields: Partial<Omit<ClickhouseAnswer, 'body'>> = {}
): { answer: ClickhouseAnswer; state: { pulled: number; cancelled: boolean } } {
  const { stream, state } = body(lines);
  return {
    answer: {
      status: 200,
      queryId: 'op1',
      summary: '{"read_rows":"1200","read_bytes":"9600","written_rows":"0"}',
      exceptionCode: null,
      exceptionTag: TAG,
      format: CLICKHOUSE_READ_FORMAT,
      timezone: 'UTC',
      ...fields,
      body: stream
    },
    state
  };
}

const rowsOf = (count: number) => Array.from({ length: count }, (_, i) => `[${i}, "v${i}"]\n`);
const HEAD = ['["n", "s"]\n', '["UInt64", "Nullable(String)"]\n'];

function setup(
  answers: Array<ClickhouseAnswer | Error>,
  options: { userReadonly?: 0 | 1 | 2; lease?: () => Promise<never>; leaseMs?: number } = {}
) {
  const sent: ClickhouseRequestInput[] = [];
  let released = 0;
  const control = new AbortController();
  const reads = new ClickhouseReads({
    lease:
      options.lease ??
      (async () => {
        // A slow connect, for the run's times.
        if (options.leaseMs) await Bun.sleep(options.leaseMs);
        return {
          endpoint: { username: 'monghoul_reader', password: 'secret' } as never,
          userReadonly: options.userReadonly ?? 0,
          settings: {},
          signal: control.signal,
          lifecycle: new AbortController().signal,
          generation: {},
          release: () => {
            released++;
          }
        } satisfies ClickhouseLease;
      }),
    send: async (_endpoint, input) => {
      sent.push(input);
      const next = answers.shift();
      if (!next) throw new Error('no answer left');
      if (next instanceof Error) throw next;
      return next;
    }
  });
  const run = (fields: Partial<ClickhouseReadRun> = {}) =>
    reads.run({
      operationId: 'op1',
      requestDigest: 'digest',
      target: TARGET,
      database: 'events',
      text: 'SELECT n, s FROM t',
      command: 'SELECT',
      resultLimit: 2,
      deadlineAt: Date.now() + 32_000,
      signal: control.signal,
      ...fields
    });
  return { run, sent, released: () => released, control };
}

describe('the settings of a read', () => {
  it('sends the format, readonly = 2, the time limit in seconds, and no number quoting', () => {
    expect(readSettings(0, 1_500)).toEqual({
      default_format: CLICKHOUSE_READ_FORMAT,
      readonly: 2,
      max_execution_time: 1.5,
      timeout_overflow_mode: 'throw',
      output_format_decimal_trailing_zeros: 1,
      output_format_json_quote_denormals: 1,
      output_format_json_quote_64bit_integers: 0,
      output_format_json_quote_decimals: 0,
      cancel_http_readonly_queries_on_client_close: 1
    });
    expect(readSettings(2, 30_000)).toMatchObject({ readonly: 2, max_execution_time: 30 });
  });

  it('sends only the format for a user with readonly = 1', () => {
    expect(readSettings(1, 30_000)).toEqual({ default_format: CLICKHOUSE_READ_FORMAT });
  });
});

describe('a read', () => {
  it('sends one request with the operation ID and the database, and the text unchanged', async () => {
    const { answer } = answerOf([...HEAD, ...rowsOf(1)]);
    const { run, sent, released } = setup([answer]);
    const result = await run({ text: 'SELECT n, s FROM t -- end' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      query: 'SELECT n, s FROM t -- end',
      queryId: 'op1',
      database: 'events',
      settings: readSettings(0, 30_000)
    });
    expect(sent[0]!.headerTimeoutMs).toBeGreaterThan(30_000);
    expect(released()).toBe(1);
    expect(result).toMatchObject({
      providerId: 'clickhouse',
      status: 'success',
      statementClass: 'read',
      command: 'SELECT',
      serverStats: { readRows: '1200', readBytes: '9600' }
    });
    expect(tabularOf(result)?.columns).toEqual([
      {
        id: 'c0',
        ordinal: 0,
        name: 'n',
        typeName: 'UInt64',
        format: 'clickhouse-json',
        category: 'integer'
      },
      {
        id: 'c1',
        ordinal: 1,
        name: 's',
        typeName: 'Nullable(String)',
        format: 'clickhouse-json',
        category: 'text'
      }
    ]);
    expect(tabularOf(result)?.completeness.reason).toBe('complete');
  });

  it('stops at the cap plus one row and ends the request', async () => {
    const { answer, state } = answerOf([...HEAD, ...rowsOf(50)]);
    const { run } = setup([answer]);
    const result = await run({ resultLimit: 2 });
    expect(tabularOf(result)?.rows).toEqual([
      ['0', 'v0'],
      ['1', 'v1']
    ]);
    expect(tabularOf(result)?.completeness).toMatchObject({
      rowsComplete: false,
      reason: 'row-limit',
      rerunRequired: true
    });
    // The head, the cap, the look-ahead row and the one chunk the stream queues ahead: the rest of
    // the 52 lines is never read.
    expect(state.pulled).toBe(6);
    expect(state.cancelled).toBe(true);
  });

  it('takes a larger limit for Load more', async () => {
    const { answer } = answerOf([...HEAD, ...rowsOf(5)]);
    const { run } = setup([answer]);
    const result = await run({ resultLimit: 10 });
    expect(tabularOf(result)?.rows).toHaveLength(5);
    expect(tabularOf(result)?.completeness.reason).toBe('complete');
  });

  it('stops at the byte budget when a row is over it', async () => {
    const big = `[1, "${'x'.repeat(9 * 1024 * 1024)}"]\n`;
    const { answer, state } = answerOf([...HEAD, '[0, "a"]\n', big, '[2, "c"]\n']);
    const { run } = setup([answer]);
    const result = await run({ resultLimit: 10 });
    expect(result.status).toBe('success');
    expect(tabularOf(result)?.rows).toEqual([['0', 'a']]);
    expect(tabularOf(result)?.completeness.reason).toBe('byte-limit');
    expect(state.cancelled).toBe(true);
  });

  it('answers a result with no columns for a statement with no output', async () => {
    const { answer } = answerOf([]);
    const { run } = setup([answer]);
    const result = await run();
    expect(result.status).toBe('success');
    expect(tabularOf(result)?.columns).toEqual([]);
  });

  it('refuses an answer in another format', async () => {
    const { answer, state } = answerOf([...HEAD], { format: 'TabSeparated' });
    const { run } = setup([answer]);
    const result = await run();
    expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', message: FORMAT_MISMATCH_TEXT });
    expect(state.cancelled).toBe(true);
  });

  it('refuses a result over the column limit', async () => {
    const names = JSON.stringify(Array.from({ length: SQL_MAX_COLUMNS + 1 }, (_, i) => `c${i}`));
    const types = JSON.stringify(Array.from({ length: SQL_MAX_COLUMNS + 1 }, () => 'UInt8'));
    const { answer } = answerOf([`${names}\n`, `${types}\n`]);
    const { run } = setup([answer]);
    expect((await run()).error?.code).toBe('RESULT_METADATA_LIMIT');
  });
});

describe("an Explain's estimate", () => {
  const plan = ['["explain"]\n', '["String"]\n', '["[{\\"Plan\\": {}}]"]\n'];

  it('adds the summed parts, rows and marks of EXPLAIN ESTIMATE to the plan', async () => {
    const estimate = answerOf([
      '["database", "table", "parts", "rows", "marks"]\n',
      '["String", "String", "UInt64", "UInt64", "UInt64"]\n',
      '["db", "a", 1, 34816, 34]\n',
      '["db", "b", 2, 18446744073709551615, 6]\n'
    ]).answer;
    const { run, sent } = setup([answerOf(plan).answer, estimate]);
    const result = await run({
      text: 'EXPLAIN PLAN indexes = 1, json = 1 SELECT 1',
      estimate: 'SELECT 1'
    });
    expect(result.estimate).toEqual({ parts: '3', rows: '18446744073709586431', marks: '40' });
    expect(sent[1]).toMatchObject({ query: 'EXPLAIN ESTIMATE SELECT 1', database: 'events' });
  });

  it('keeps a sum above UInt64, and the result validates', async () => {
    const max = '18446744073709551615';
    const estimate = answerOf([
      '["database", "table", "parts", "rows", "marks"]\n',
      '["String", "String", "UInt64", "UInt64", "UInt64"]\n',
      ...Array.from({ length: 6 }, (_, i) => `["db", "t${i}", ${max}, ${max}, ${max}]\n`)
    ]).answer;
    const { run } = setup([answerOf(plan).answer, estimate]);
    const result = await run({
      text: 'EXPLAIN PLAN indexes = 1, json = 1 SELECT 1',
      estimate: 'SELECT 1'
    });
    const sum = String(6n * BigInt(max));
    expect(sum).toBe('110680464442257309690');
    expect(result.estimate).toEqual({ parts: sum, rows: sum, marks: sum });
    const schema = sqlResultSchemaOf(
      z.literal('clickhouse'),
      neutralColumnSchemaOf('clickhouse-json')
    );
    expect(schema.safeParse(result).success).toBe(true);
  });

  it('sends the old prefix once when the server does not know an option of the new one', async () => {
    const unknown = () =>
      answerOf(
        [
          'Code: 115. DB::Exception: Unknown setting "projections" for EXPLAIN PLAN query. Supported settings: header, json. (UNKNOWN_SETTING) (version 24.8.1.1 (official build))'
        ],
        { status: 404, exceptionCode: 115 }
      ).answer;
    const text = `${CLICKHOUSE_EXPLAIN_PREFIX}SELECT 1`;
    const { run, sent } = setup([unknown(), answerOf(plan).answer]);
    const result = await run({ text });
    expect(result.status).toBe('success');
    expect(sent.map((input) => input.query)).toEqual([
      text,
      `${CLICKHOUSE_LEGACY_EXPLAIN_PREFIX}SELECT 1`
    ]);
    // A second refusal is the run's error: the run tries the old prefix one time only.
    const twice = setup([unknown(), unknown()]);
    const refused = await twice.run({ text });
    expect(refused.error).toMatchObject({ serverCode: 115 });
    expect(twice.sent).toHaveLength(2);
    // A read that is not an Explain keeps its error.
    const plain = setup([unknown()]);
    expect((await plain.run()).error).toMatchObject({ serverCode: 115 });
    expect(plain.sent).toHaveLength(1);
  });

  it('answers the plan with no estimate when the estimate fails or is empty', async () => {
    const empty = answerOf([
      '["database", "table", "parts", "rows", "marks"]\n',
      '["String", "String", "UInt64", "UInt64", "UInt64"]\n'
    ]).answer;
    const first = setup([answerOf(plan).answer, empty]);
    expect((await first.run({ estimate: 'SELECT 1' })).estimate).toBeUndefined();
    const second = setup([answerOf(plan).answer, new Error('lost')]);
    const result = await second.run({ estimate: 'SELECT 1' });
    expect(result.status).toBe('success');
    expect(result.estimate).toBeUndefined();
  });
});

describe('the values', () => {
  it("writes a JSON column's string as JSON text, and keeps a number's digits", async () => {
    const { answer } = answerOf([
      '["d", "a"]\n',
      '["Dynamic", "Array(Int64)"]\n',
      '["dyn text", [9223372036854775807, -1]]\n',
      '[18446744073709551615, []]\n'
    ]);
    const { run } = setup([answer]);
    const result = await run({ resultLimit: 10 });
    expect(tabularOf(result)?.rows).toEqual([
      ['"dyn text"', '[9223372036854775807, -1]'],
      ['18446744073709551615', '[]']
    ]);
  });

  it('adds a notice for a readonly = 1 user whose result has a float or a decimal column', async () => {
    const floats = setup([answerOf(['["f"]\n', '["Float64"]\n', '[null]\n']).answer], {
      userReadonly: 1
    });
    expect((await floats.run()).notices).toEqual([
      { severity: 'NOTICE', message: READONLY_VALUES_NOTICE }
    ]);
    const texts = setup([answerOf(['["s"]\n', '["String"]\n', '["a"]\n']).answer], {
      userReadonly: 1
    });
    expect((await texts.run()).notices).toBeUndefined();
    const writer = setup([answerOf(['["f"]\n', '["Float64"]\n', '["nan"]\n']).answer]);
    expect((await writer.run()).notices).toBeUndefined();
  });

  it('adds the readonly = 1 notice for a nested float or decimal, not for nested text', async () => {
    for (const type of ['Array(Float64)', 'Map(String, Decimal(9, 2))', 'Dynamic', 'JSON']) {
      const { run } = setup([answerOf(['["a"]\n', `["${type}"]\n`, '[[null]]\n']).answer], {
        userReadonly: 1
      });
      expect((await run()).notices).toEqual([
        { severity: 'NOTICE', message: READONLY_VALUES_NOTICE }
      ]);
    }
    const texts = setup([answerOf(['["a"]\n', '["Array(String)"]\n', '[["x"]]\n']).answer], {
      userReadonly: 1
    });
    expect((await texts.run()).notices).toBeUndefined();
  });

  it('marks a nested value whose bytes are not UTF-8', async () => {
    const row = new Uint8Array([...enc.encode('[["'), 0xff, ...enc.encode('A"]]\n')]);
    const { run } = setup([answerOf(['["a"]\n', '["Array(String)"]\n', row]).answer]);
    const result = await run();
    expect(tabularOf(result)?.rows).toEqual([['["\uFFFDA"]']]);
    expect(result.notices).toEqual([{ severity: 'NOTICE', message: NESTED_BYTES_NOTICE }]);
  });

  it('reads bytes that are not UTF-8 as a bytes cell, and the text \\xff as text', async () => {
    const row = new Uint8Array([
      ...enc.encode('["'),
      0xff,
      0x41,
      ...enc.encode('", "\\\\xff41"]\n')
    ]);
    const { run } = setup([answerOf(['["b", "t"]\n', '["String", "String"]\n', row]).answer]);
    const result = await run();
    expect(tabularOf(result)?.rows).toEqual([
      [{ kind: 'bytes', hex: 'ff41', originalBytes: 2 }, '\\xff41']
    ]);
    expect(result.notices).toBeUndefined();
  });

  it('keeps bytes in a json column as JSON text, with its own notice', async () => {
    const row = new Uint8Array([...enc.encode('["'), 0xff, ...enc.encode('"]\n')]);
    const { run } = setup([answerOf(['["d"]\n', '["Dynamic"]\n', row]).answer]);
    const result = await run();
    expect(tabularOf(result)?.rows).toEqual([[JSON.stringify('\\xff')]]);
    expect(result.notices).toEqual([{ severity: 'NOTICE', message: JSON_BYTES_NOTICE }]);
  });

  it("names the zone of a DateTime column: its own, else the session's", async () => {
    const { answer } = answerOf(
      ['["a", "b", "c"]\n', `["DateTime", "DateTime64(3, 'Asia/Tokyo')", "Date"]\n`],
      {
        timezone: 'Europe/Berlin'
      }
    );
    const { run } = setup([answer]);
    expect(tabularOf(await run())?.columns.map((c) => c.timeZone)).toEqual([
      'Europe/Berlin',
      'Asia/Tokyo',
      undefined
    ]);
  });
});

describe('the server errors', () => {
  const failed = (text: string, code: number) =>
    answerOf([text], { status: code === 62 ? 400 : 500, exceptionCode: code }).answer;

  it('gives a syntax error its number, its message and its UTF-16 position', async () => {
    // "é" is two UTF-8 bytes and one UTF-16 unit: byte position 13 is UTF-16 offset 12.
    const text = "SELECT 'é' FROMM t";
    const message =
      'Code: 62. DB::Exception: Syntax error: failed at position 13 (FROMM): FROMM t. Expected one of: end of query. (SYNTAX_ERROR) (version 26.8.34.13 (official build))';
    const { run } = setup([failed(message, 62)]);
    const result = await run({ text });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({
      code: 'QUERY_SYNTAX',
      serverCode: 62,
      serverCodeName: 'SYNTAX_ERROR',
      position: 11
    });
    expect(text.slice(result.error!.position!)).toBe('FROMM t');
  });

  const constraint = (setting: string, rule = 'should not be changed') =>
    failed(
      `Code: 452. DB::Exception: Setting ${setting} ${rule}. (SETTING_CONSTRAINT_VIOLATION)`,
      452
    );
  const without = (...names: string[]) =>
    Object.fromEntries(
      Object.entries(readSettings(0, 30_000)).filter(([key]) => !names.includes(key))
    );

  it('the edit capture pins its settings; a constraint on one ends it', async () => {
    const lease = { endpoint: {}, userReadonly: 0 } as unknown as ClickhouseLease;
    const sent: ClickhouseRequestInput[] = [];
    const replies =
      (answers: ClickhouseAnswer[]) =>
      async (_endpoint: unknown, input: ClickhouseRequestInput) => {
        sent.push(input);
        return answers.shift() as ClickhouseAnswer;
      };
    const read = {
      text: 'SELECT 1',
      queryId: 'op1:edit3',
      database: 'events',
      limitMs: 2000,
      deadlineAt: Date.now() + 5000,
      signal: new AbortController().signal,
      pinned: CAPTURE_SETTINGS
    };
    expect(CAPTURE_SETTINGS).toMatchObject({ limit: 0, offset: 0, additional_table_filters: '{}' });
    // Another setting under a constraint drops as before; the pins stay.
    await openReadAnswer(
      replies([constraint('max_execution_time'), answerOf([...HEAD]).answer]),
      lease,
      read
    );
    expect(sent[0]?.settings).toMatchObject(CAPTURE_SETTINGS);
    expect(sent[1]?.settings).toMatchObject(CAPTURE_SETTINGS);
    expect(sent[1]?.settings).not.toHaveProperty('max_execution_time');
    // A constraint on a pinned setting is the error: the probe never runs without it.
    sent.length = 0;
    const error = await rejection<ClickhouseServerError>(
      openReadAnswer(replies([constraint('limit')]), lease, read)
    );
    expect(error).toBeInstanceOf(ClickhouseServerError);
    expect(sent).toHaveLength(1);
  });

  it('drops only the setting a settings constraint names, one a try', async () => {
    const { answer } = answerOf([...HEAD, ...rowsOf(1)]);
    const { run, sent } = setup([
      constraint('max_execution_time', "shouldn't be greater than 10"),
      constraint('cancel_http_readonly_queries_on_client_close'),
      answer
    ]);
    const result = await run();
    expect(result.status).toBe('success');
    expect(result.notices).toBeUndefined();
    expect(sent.map((input) => input.settings)).toEqual([
      readSettings(0, 30_000),
      without('max_execution_time'),
      without('max_execution_time', 'cancel_http_readonly_queries_on_client_close')
    ]);
  });

  it('says which values changed when an output setting was dropped', async () => {
    const { answer } = answerOf([
      '["f", "d"]\n',
      '["Float64", "Decimal(9, 2)"]\n',
      '[null, 1.5]\n'
    ]);
    const { run } = setup([constraint('output_format_json_quote_denormals'), answer]);
    const result = await run();
    expect(result.notices).toEqual([
      {
        severity: 'NOTICE',
        message: constrainedValuesNotice(['output_format_json_quote_denormals'])!
      }
    ]);
    expect(constrainedValuesNotice(['output_format_json_quote_denormals'])).toBe(
      "The server's settings profile does not allow output_format_json_quote_denormals, so the server sent NaN and infinity as NULL."
    );
    expect(constrainedValuesNotice(['max_execution_time'])).toBeNull();
  });

  it('says nested numbers can be strings when a profile holds the quote settings', async () => {
    const { answer } = answerOf(['["a"]\n', '["Array(Int64)"]\n', '[["1", "2"]]\n']);
    const { run } = setup([constraint('output_format_json_quote_64bit_integers'), answer]);
    const result = await run();
    expect(result.notices).toEqual([
      {
        severity: 'NOTICE',
        message:
          "The server's settings profile does not allow output_format_json_quote_64bit_integers = 0, so numbers inside nested values can show as strings."
      }
    ]);
    expect(constrainedQuoteNotice(['max_execution_time'])).toBeNull();
    // A result with no nested value gets no notice.
    const flat = answerOf(['["n"]\n', '["Int64"]\n', '["1"]\n']).answer;
    const second = setup([constraint('output_format_json_quote_decimals'), flat]);
    expect((await second.run()).notices).toBeUndefined();
  });

  it('never drops readonly or the format, and a 452 with no setting it sent is the error', async () => {
    for (const text of [
      constraint('readonly'),
      constraint('default_format'),
      constraint('max_threads'),
      failed('Code: 452. DB::Exception: Some constraint. (SETTING_CONSTRAINT_VIOLATION)', 452)
    ]) {
      const { run, sent } = setup([text]);
      const result = await run();
      expect(result.error).toMatchObject({ code: 'DATABASE_ERROR', serverCode: 452 });
      expect(sent).toHaveLength(1);
    }
    const error = (code: number, message: string) =>
      new ClickhouseServerError({ code, codeName: null, message, position: null });
    const settings = readSettings(0, 1_000);
    expect(constrainedSetting(error(452, 'Setting max_execution_time x'), settings)).toBe(
      'max_execution_time'
    );
    expect(constrainedSetting(error(164, 'Setting max_execution_time x'), settings)).toBeNull();
  });

  it('a 452 on the second try that names nothing more is the error', async () => {
    const { run, sent } = setup([
      constraint('max_execution_time'),
      failed('Code: 452. DB::Exception: Setting readonly should not be changed.', 452)
    ]);
    expect((await run()).error).toMatchObject({ serverCode: 452 });
    expect(sent).toHaveLength(2);
  });

  it("takes the credentials out of a proxy's echo, also on a settings try", async () => {
    const echo = (status: number) =>
      answerOf(['<html>502 X-ClickHouse-User: monghoul_reader X-ClickHouse-Key: secret</html>'], {
        status,
        exceptionCode: null
      }).answer;
    for (const answers of [[echo(502)], [constraint('max_execution_time'), echo(503)]]) {
      const { run } = setup(answers);
      const message = (await run()).error?.message ?? '';
      expect(message).toContain('[hidden]');
      expect(message).not.toContain('secret');
      expect(message).not.toContain('monghoul_reader');
    }
  });

  it('reads a timeout after rows as QUERY_TIMEOUT with the profile limit', async () => {
    const message =
      'Code: 159. DB::Exception: Timeout exceeded: elapsed 1.0 seconds. (TIMEOUT_EXCEEDED)';
    const length = enc.encode(`${message}\n`).byteLength;
    const block = `__exception__\r\n${TAG}\r\n${message}\n${length} ${TAG}\r\n__exception__\r\n`;
    const { answer } = answerOf([...HEAD, '[0, "a"]\n', block]);
    const { run } = setup([answer]);
    const result = await run({ resultLimit: 10 });
    expect(result.status).toBe('error');
    expect(result.error).toMatchObject({
      code: 'QUERY_TIMEOUT',
      serverCode: 159,
      retryable: true,
      message: 'The query passed its time limit of 30000 ms.'
    });
  });

  it('keeps an application code of the lease; a refused connect is CONNECTION_REFUSED', async () => {
    const stale = setup([], {
      lease: async () => {
        throw new StaleProfileRevisionError('ch1');
      }
    });
    expect((await stale.run()).error?.code).toBe('PROFILE_CONFLICT');
    const refused = setup([
      new ClickhouseTransportError('The server refused the connection.', 'network', 'ECONNREFUSED')
    ]);
    expect((await refused.run()).error).toMatchObject({
      code: 'CONNECTION_REFUSED',
      retryable: true
    });
    // Bun 1.4.2 names a closed port by its own code.
    const older = setup([
      new ClickhouseTransportError('Unable to connect.', 'network', 'ConnectionRefused')
    ]);
    expect((await older.run()).error?.code).toBe('CONNECTION_REFUSED');
    const lost = setup([new ClickhouseTransportError('Reset.', 'network', 'ECONNRESET')]);
    expect((await lost.run()).error).toMatchObject({ code: 'CONNECTION_LOST', retryable: true });
  });

  it('a transport timeout before the first row is QUERY_TIMEOUT only after the deadline', async () => {
    const timeout = () => new ClickhouseTransportError('No answer.', 'timeout', 'ETIMEDOUT');
    const late = setup([timeout()]);
    expect((await late.run({ deadlineAt: Date.now() - 1 })).error).toMatchObject({
      code: 'QUERY_TIMEOUT',
      message: 'The query passed its time limit of 30000 ms.'
    });
    const early = setup([timeout()]);
    expect((await early.run()).error).toMatchObject({ code: 'CONNECTION_LOST' });
  });

  it('reads Code 394 as QUERY_TIMEOUT after the deadline and QUERY_CANCELLED before it', () => {
    const cancelled = new ClickhouseServerError({
      code: 394,
      codeName: 'QUERY_WAS_CANCELLED',
      message: 'Query was cancelled.',
      position: null
    });
    expect(clickhouseProviderError(cancelled, '', true)).toMatchObject({
      code: 'QUERY_TIMEOUT',
      retryable: true
    });
    expect(clickhouseProviderError(cancelled, '', false)).toMatchObject({
      code: 'QUERY_CANCELLED',
      retryable: false
    });
  });

  it('gives the lease back on an error, a stop and the deadline', async () => {
    const failedRun = setup([new Error('broken')]);
    await failedRun.run();
    expect(failedRun.released()).toBe(1);
    const stopped = setup([]);
    stopped.control.abort(new QueryCancelledError('user'));
    await stopped.run();
    expect(stopped.released()).toBe(1);
    const late = setup([]);
    late.control.abort(new QueryTimeoutError(32_000));
    await late.run();
    expect(late.released()).toBe(1);
  });
});

describe('a stop and the client deadline', () => {
  it('is cancelled with nothing sent when the stop comes before the request', async () => {
    const { run, sent, control } = setup([]);
    control.abort(new QueryCancelledError('user'));
    const result = await run();
    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'not-dispatched' }
    });
    // Nothing went out, so no KILL either.
    expect(sent).toHaveLength(0);
  });

  /** The KILL's answer when it stopped `op1`: one row. */
  const KILLED_ROW = 'waiting\top1\tmonghoul_reader\tSELECT 1\n';

  /** A read whose body stops the run at its first pull, and the KILL's answer. */
  async function stoppedWhileRows(
    killStatus: number | Error,
    killBody = KILLED_ROW,
    reason: Error = new QueryCancelledError('user')
  ) {
    const control = new AbortController();
    const sent: ClickhouseRequestInput[] = [];
    let released = 0;
    let dataOpenAtKill = false;
    const reads = new ClickhouseReads({
      lease: async () => ({
        endpoint: {} as never,
        userReadonly: 0,
        settings: {},
        signal: control.signal,
        lifecycle: new AbortController().signal,
        generation: {},
        release: () => {
          released++;
        }
      }),
      send: async (_endpoint, input) => {
        sent.push(input);
        if (sent.length > 1) {
          dataOpenAtKill = sent[0]!.signal?.aborted === false;
          if (killStatus instanceof Error) throw killStatus;
          return { ...answerOf([killBody]).answer, status: killStatus };
        }
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(HEAD.join('')));
          },
          pull() {
            control.abort(reason);
            throw new Error('aborted');
          }
        });
        return { ...answerOf([]).answer, body: stream };
      }
    });
    const result = await reads.run({
      operationId: 'op1',
      requestDigest: 'd',
      target: TARGET,
      database: 'events',
      text: 'SELECT 1',
      command: 'SELECT',
      resultLimit: 10,
      deadlineAt: Date.now() + 10_000,
      signal: control.signal
    });
    return { result, sent, released, dataOpenAtKill };
  }

  it('sends a KILL by the query ID when the stop comes after the request', async () => {
    const { result, sent, released } = await stoppedWhileRows(200);
    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'server-confirmed' }
    });
    expect(sent[1]).toMatchObject({
      query: 'KILL QUERY WHERE query_id = {id:String} ASYNC',
      headerTimeoutMs: CLICKHOUSE_KILL_TIMEOUT_MS
    });
    // The text format only, and no readonly, which a readonly = 1 user may not send.
    expect(sent[1]!.settings).toEqual({ param_id: 'op1', default_format: 'TabSeparated' });
    // Its own signal, not the run's, which is aborted.
    expect(sent[1]!.signal?.aborted).toBe(false);
    expect(released).toBe(1);
  });

  it('ends the data request only after the KILL, so the KILL finds the query', async () => {
    const { sent, dataOpenAtKill } = await stoppedWhileRows(200);
    expect(dataOpenAtKill).toBe(true);
    expect(sent[0]!.signal?.aborted).toBe(true);
  });

  it('closes the data request at once on a disconnect while the KILL is on the way', async () => {
    const control = new AbortController();
    const life = new AbortController();
    const sent: ClickhouseRequestInput[] = [];
    let released = 0;
    const reads = new ClickhouseReads({
      lease: async () => ({
        endpoint: {} as never,
        userReadonly: 0,
        settings: {},
        signal: AbortSignal.any([control.signal, life.signal]),
        lifecycle: life.signal,
        generation: {},
        release: () => {
          released++;
        }
      }),
      send: async (_endpoint, input) => {
        sent.push(input);
        // The KILL never answers.
        if (sent.length > 1) return new Promise<never>(() => {});
        const signal = input.signal as AbortSignal;
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(HEAD.join('')));
          },
          pull: () =>
            new Promise<void>((_resolve, reject) => {
              if (signal.aborted) reject(new Error('aborted'));
              signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
            })
        });
        return { ...answerOf([]).answer, body: stream };
      }
    });
    const pending = reads.run({
      operationId: 'op1',
      requestDigest: 'd',
      target: TARGET,
      database: 'events',
      text: 'SELECT 1',
      command: 'SELECT',
      resultLimit: 10,
      deadlineAt: Date.now() + 10_000,
      signal: control.signal
    });
    while (sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
    control.abort(new QueryCancelledError('user'));
    while (sent.length < 2) await new Promise((resolve) => setTimeout(resolve, 1));
    // The Stop's KILL is on the way, so the data request stays open.
    expect(sent[0]!.signal?.aborted).toBe(false);
    life.abort(new Error('disconnect'));
    const started = Date.now();
    const result = await pending;
    expect(Date.now() - started).toBeLessThan(CLICKHOUSE_KILL_TIMEOUT_MS);
    expect(sent[0]!.signal?.aborted).toBe(true);
    expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'client-disconnected' });
    expect(released).toBe(1);
  });

  it('is client-disconnected when the KILL found no query, was refused or got no answer', async () => {
    for (const [status, text] of [
      [200, ''],
      [200, 'waiting\top2\tmonghoul_reader\tSELECT 1\n'],
      [500, KILLED_ROW]
    ] as const) {
      expect((await stoppedWhileRows(status, text)).result.cancellation?.confirmation).toBe(
        'client-disconnected'
      );
    }
    expect((await stoppedWhileRows(new Error('lost'))).result.cancellation?.confirmation).toBe(
      'client-disconnected'
    );
  });

  it('sends the KILL when the coordinator ends a dispatched run at its deadline', async () => {
    const { result, sent } = await stoppedWhileRows(200, KILLED_ROW, new QueryTimeoutError(10_000));
    expect(result.error).toMatchObject({ code: 'QUERY_TIMEOUT', retryable: true });
    expect(sent[1]?.query).toBe('KILL QUERY WHERE query_id = {id:String} ASYNC');
  });

  it('sends the KILL when the stop comes during the second try of a settings constraint', async () => {
    const control = new AbortController();
    const sent: ClickhouseRequestInput[] = [];
    const reads = new ClickhouseReads({
      lease: async () => ({
        endpoint: {} as never,
        userReadonly: 0,
        settings: {},
        signal: control.signal,
        lifecycle: new AbortController().signal,
        generation: {},
        release: () => {}
      }),
      send: async (_endpoint, input) => {
        sent.push(input);
        if (sent.length === 1) {
          return answerOf(
            ['Code: 452. DB::Exception: Setting max_execution_time should not be changed.'],
            {
              status: 500,
              exceptionCode: 452
            }
          ).answer;
        }
        if (sent.length === 2) {
          control.abort(new QueryCancelledError('user'));
          throw new ClickhouseTransportError('aborted', 'aborted', 'ABORT_ERR');
        }
        return answerOf([KILLED_ROW]).answer;
      }
    });
    const result = await reads.run({
      operationId: 'op1',
      requestDigest: 'd',
      target: TARGET,
      database: 'events',
      text: 'SELECT 1',
      command: 'SELECT',
      resultLimit: 10,
      deadlineAt: Date.now() + 10_000,
      signal: control.signal
    });
    expect(result.cancellation).toEqual({ reason: 'user', confirmation: 'server-confirmed' });
    expect(sent.map((input) => input.query)).toEqual([
      'SELECT 1',
      'SELECT 1',
      'KILL QUERY WHERE query_id = {id:String} ASYNC'
    ]);
    // The second try keeps the cancel on close.
    expect(sent[1]!.settings).toMatchObject({ cancel_http_readonly_queries_on_client_close: 1 });
  });

  it('is QUERY_TIMEOUT when the coordinator ends the run at its deadline', async () => {
    const { run, control } = setup([]);
    control.abort(new QueryTimeoutError(32_000));
    const result = await run();
    expect(result.error).toMatchObject({ code: 'QUERY_TIMEOUT', retryable: true });
  });
});

describe('the parts', () => {
  it('maps a 1-based UTF-8 byte position to a UTF-16 offset', () => {
    expect(utf16OfBytePosition('SELECT', 1)).toBe(0);
    expect(utf16OfBytePosition('é1', 3)).toBe(1);
    expect(utf16OfBytePosition('😀x', 5)).toBe(2);
    // One past the end is the end; inside a character or outside the text is none.
    expect(utf16OfBytePosition('ab', 3)).toBe(2);
    expect(utf16OfBytePosition('é', 2)).toBeUndefined();
    expect(utf16OfBytePosition('ab', 9)).toBeUndefined();
    expect(utf16OfBytePosition('ab', 0)).toBeUndefined();
  });

  it('gives each type its category and each token its text', () => {
    expect(categoryOf('Nullable(LowCardinality(String))')).toBe('text');
    expect(categoryOf('Decimal(18, 4)')).toBe('decimal');
    expect(categoryOf("DateTime64(3, 'UTC')")).toBe('timestamp');
    expect(categoryOf('Array(UInt8)')).toBe('json');
    expect(categoryOf('Point')).toBe('json');
    expect(categoryOf('Map(String, UInt8)')).toBe('json');
    expect(categoryOf('Int256')).toBe('integer');
    expect(categoryOf('AggregateFunction(uniq, UInt64)')).toBe('other');
    expect(clickhouseCellText({ t: 'null' })).toBeNull();
    expect(clickhouseCellText({ t: 'bool', value: false })).toBe('false');
    expect(clickhouseCellText({ t: 'number', text: '18446744073709551615' })).toBe(
      '18446744073709551615'
    );
    expect(clickhouseCellText({ t: 'bytes', bytes: Uint8Array.of(0xff, 0x01) })).toBe('\\xff01');
  });

  it('names an unknown error a database error', () => {
    expect(clickhouseProviderError(new Error('odd'), 'SELECT 1', false)).toEqual({
      code: 'DATABASE_ERROR',
      message: 'odd',
      retryable: false
    });
  });
});

describe('read details: positions, names, server codes and timing', () => {
  const serverError = (code: number, codeName: string | null = null) =>
    new ClickhouseServerError({ code, codeName, message: 'Server text.', position: null });

  it('moves a position past a character that is one UTF-16 unit and three bytes', () => {
    // U+FFFF is three bytes in UTF-8 and one unit in UTF-16.
    expect(utf16OfBytePosition('￿x', 4)).toBe(1);
  });

  it('names an unknown table and an unknown database', () => {
    expect(clickhouseProviderError(serverError(60), '', false)).toMatchObject({
      code: 'RESOURCE_NOT_FOUND',
      retryable: false
    });
    expect(clickhouseProviderError(serverError(81), '', false)).toMatchObject({
      code: 'DATABASE_NOT_FOUND'
    });
  });

  it('keeps a server code of 1, and no code of 0', () => {
    expect(clickhouseProviderError(serverError(1, 'UNSUPPORTED_METHOD'), '', false)).toStrictEqual({
      code: 'DATABASE_ERROR',
      message: 'Server text.',
      retryable: false,
      serverCode: 1,
      serverCodeName: 'UNSUPPORTED_METHOD'
    });
    expect(clickhouseProviderError(serverError(0, 'X'), '', false)).toStrictEqual({
      code: 'DATABASE_ERROR',
      message: 'Server text.',
      retryable: false
    });
  });

  it('reads a transport failure other than a timeout as a lost connection after the deadline', () => {
    const reset = new ClickhouseTransportError('Down.', 'network', 'ECONNRESET');
    expect(clickhouseProviderError(reset, '', true)).toStrictEqual({
      code: 'CONNECTION_LOST',
      message: 'Down.',
      retryable: true
    });
  });

  it('gives server stats only when the summary gives both counts', async () => {
    const stats = async (summary: string | null) => {
      const { answer } = answerOf([...HEAD, ...rowsOf(1)], { summary });
      return (await setup([answer]).run()).serverStats;
    };
    expect(await stats('{"read_rows":"5","read_bytes":"7"}')).toEqual({
      readRows: '5',
      readBytes: '7'
    });
    expect(await stats(null)).toBeUndefined();
    expect(await stats('{"read_bytes":"7"}')).toBeUndefined();
    expect(await stats('{"read_rows":"5"}')).toBeUndefined();
  });

  it('measures the connection time from the start of the run', async () => {
    let clock = 1_000_000;
    const now = spyOn(performance, 'now').mockImplementation(() => clock++);
    try {
      const { answer } = answerOf([...HEAD, ...rowsOf(1)]);
      const result = await setup([answer]).run();
      expect(result.connectionTimeMs).toBeGreaterThanOrEqual(0);
      expect(result.connectionTimeMs).toBeLessThan(1000);
      const failed = await setup([], {
        lease: async () => {
          throw new Error('no lease');
        }
      }).run();
      expect(failed.connectionTimeMs).toBeGreaterThanOrEqual(0);
      expect(failed.connectionTimeMs).toBeLessThan(1000);
    } finally {
      now.mockRestore();
    }
  });

  it('has an execution time of exactly 0 when the lease fails', async () => {
    const failed = await setup([], {
      lease: async () => {
        throw new Error('no lease');
      }
    }).run();
    expect(failed).toMatchObject({ status: 'error', executionTimeMs: 0 });
  });

  it('listens for the stop once', async () => {
    const { answer } = answerOf([...HEAD, ...rowsOf(1)]);
    const { run, control } = setup([answer]);
    const add = spyOn(control.signal, 'addEventListener');
    try {
      await run();
      const abortCalls = add.mock.calls.filter((call) => call[0] === 'abort');
      expect(abortCalls.length).toBeGreaterThan(0);
      for (const call of abortCalls) expect(call[2]).toEqual({ once: true });
    } finally {
      add.mockRestore();
    }
  });

  it('adds the readonly = 1 notice when only one column of several is a float', async () => {
    const mixed = setup(
      [answerOf(['["s", "f"]\n', '["String", "Float64"]\n', '["a", 1.5]\n']).answer],
      { userReadonly: 1 }
    );
    expect((await mixed.run()).notices).toEqual([
      { severity: 'NOTICE', message: READONLY_VALUES_NOTICE }
    ]);
  });

  it('reads the type of a column with spaces around it', () => {
    expect(categoryOf(' Nullable(Int8) ')).toBe('integer');
    expect(clickhouseCellText({ t: 'bool', value: true })).toBe('true');
  });
});

describe('the reserved bytes of the envelope', () => {
  // Eight rows of 1,000,000 bytes, then one row of `n` bytes. The envelope with no row has an exact
  // size, and the collector keeps the last row when it fits what is left of the 8 MiB budget. The
  // two sizes below are the last that fits and the first that does not. They change when the
  // envelope's fields change, and then they must be measured again.
  const rowsKept = async (n: number) => {
    const big = `["${'x'.repeat(1_000_000)}"]\n`;
    const { answer } = answerOf([
      '["s"]\n',
      '["String"]\n',
      ...Array.from({ length: 8 }, () => big),
      `["${'y'.repeat(n)}"]\n`
    ]);
    const result = await setup([answer]).run({ resultLimit: 20 });
    return tabularOf(result)?.rows.length;
  };

  it('keeps the last row that fits the budget and leaves out the next byte', async () => {
    expect(await rowsKept(387_394)).toBe(9);
    expect(await rowsKept(387_395)).toBe(8);
  });
});

describe('the run times', () => {
  it('the total holds the connection time, so the query time is never negative', async () => {
    const { answer } = answerOf([...HEAD, ...rowsOf(1)]);
    const { run } = setup([answer], { leaseMs: 60 });
    const result = await run();
    expect(result.connectionTimeMs).toBeGreaterThanOrEqual(50);
    // The result header shows the total less the connection time as the query's time.
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(result.connectionTimeMs);
  });
});
