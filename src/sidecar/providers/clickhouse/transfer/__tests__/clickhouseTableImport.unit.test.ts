import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  ClickhouseImportBatches,
  type PreparedImportBatch
} from '@sidecar/providers/clickhouse/transfer/clickhouseImportExecutor';
import type { ChImportEngine } from '@sidecar/providers/clickhouse/transfer/clickhouseImportStatements';
import {
  clickhouseTableWriter,
  IMPORT_COUNT_TEXT,
  IMPORT_SETTINGS,
  IMPORT_TTL_TEXT
} from '@sidecar/providers/clickhouse/transfer/clickhouseTableImport';
import type { CoordinatedOutcome } from '@sidecar/providers/run/queryRunTypes';
import type { SqlImportBatch } from '@sidecar/providers/sql/transfer/sqlTableWriter';

/**
 * ClickHouse's Import into Table writer with a fake coordinator: the batch pins the input settings,
 * a server count that differs from the rows sent is unknown for a table that no view reads, and a
 * cancelled INSERT after a clear says that the table was cleared.
 */

const ENGINE: ChImportEngine = {
  database: 'db',
  name: 't',
  engine: 'MergeTree',
  sortingKey: ['id'],
  columns: [
    { name: 'id', type: 'UInt32', defaultKind: '', inKey: true },
    { name: 's', type: 'String', defaultKind: '', inKey: false }
  ],
  fingerprint: 'f',
  timezone: 'UTC',
  views: 0
};

type Answer = Partial<SqlResult> & { status?: 'success' | 'cancelled' | 'error' | 'unknown' };

function setup(answers: Answer[], options: { afterWriteThrows?: boolean } = {}) {
  const sent: PreparedImportBatch[] = [];
  const batches = new ClickhouseImportBatches();
  const put = batches.put.bind(batches);
  batches.put = (id, batch) => {
    sent.push(batch);
    put(id, batch);
  };
  const writer = clickhouseTableWriter({
    contexts: { lease: async () => ({}) as never },
    targetOf: async () => ({}) as never,
    batches,
    run: async (input) => {
      const { status = 'success', ...result } = answers.shift() ?? {};
      return {
        state: 'completed',
        operationId: input.operationId,
        target: {} as never,
        status,
        published: false,
        result: { operationId: input.operationId, ...result } as SqlResult
      } as CoordinatedOutcome<SqlResult>;
    },
    afterWrite: () => {
      if (options.afterWriteThrows) throw new Error('the windows are gone');
    }
  });
  const batch = (overrides: Partial<SqlImportBatch> = {}, engine = ENGINE): SqlImportBatch => ({
    operationId: 'b1',
    importId: 'imp',
    profile: { id: 'p1', target: { revision: 1, config: { queryTimeoutMs: 30_000 } } } as never,
    locator: {} as never,
    described: { table: {} as never, engine },
    columns: ['id', 's'],
    rows: [
      ['1', 'a'],
      ['2', 'b'],
      ['3', 'c']
    ],
    strategy: 'insert',
    clearFirst: false,
    ...overrides
  });
  return { writer, batch, sent };
}

describe('the ClickHouse import writer', () => {
  it('the INSERT pins every input setting that changes what the reader reads', async () => {
    const { writer, batch, sent } = setup([{ affectedRows: '3' }]);
    expect(await writer.writeBatch(batch(), new AbortController().signal)).toEqual({
      status: 'committed',
      rows: 3
    });
    expect(sent[0]?.settings).toEqual(IMPORT_SETTINGS);
    // Every key, so a dropped pin fails here.
    expect(IMPORT_SETTINGS).toEqual({
      input_format_null_as_default: 0,
      input_format_parallel_parsing: 0,
      input_format_allow_errors_num: 0,
      input_format_allow_errors_ratio: 0,
      input_format_tsv_skip_first_lines: 0,
      format_tsv_null_representation: '\\N',
      input_format_tsv_empty_as_default: 0,
      input_format_tsv_crlf_end_of_line: 0,
      input_format_tsv_allow_variable_number_of_columns: 0,
      input_format_tsv_detect_header: 0,
      input_format_tsv_skip_trailing_empty_lines: 0,
      date_time_input_format: 'basic',
      input_format: 'TabSeparated',
      input_format_tsv_enum_as_number: 0,
      bool_true_representation: 'true',
      bool_false_representation: 'false',
      input_format_ipv4_default_on_conversion_error: 0,
      input_format_ipv6_default_on_conversion_error: 0,
      cast_ipv4_ipv6_default_on_conversion_error: 0,
      precise_float_parsing: 1
    });
  });

  it('a server count that differs from the rows sent is unknown when no view reads the table', async () => {
    const { writer, batch } = setup([{ affectedRows: '2' }]);
    expect(await writer.writeBatch(batch(), new AbortController().signal)).toEqual({
      status: 'unknown',
      message: IMPORT_COUNT_TEXT('2', 3)
    });
    // A view adds its own rows to the count, so a table that a view reads keeps the rows sent.
    const viewed = setup([{ affectedRows: '6' }]);
    expect(
      await viewed.writer.writeBatch(
        viewed.batch({}, { ...ENGINE, views: 1 }),
        new AbortController().signal
      )
    ).toEqual({ status: 'committed', rows: 3 });
    // No count in the answer: the rows sent.
    const silent = setup([{ affectedRows: null }]);
    expect(await silent.writer.writeBatch(silent.batch(), new AbortController().signal)).toEqual({
      status: 'committed',
      rows: 3
    });
  });

  it('a batch into a table with a TTL carries the note that rows past it go', async () => {
    const { writer, batch } = setup([{ affectedRows: '3' }]);
    expect(
      await writer.writeBatch(batch({}, { ...ENGINE, ttl: true }), new AbortController().signal)
    ).toEqual({ status: 'committed', rows: 3, note: IMPORT_TTL_TEXT });
    // The note names the count: the server's count holds the rows the TTL dropped.
    expect(IMPORT_TTL_TEXT).toContain('fewer rows than this count');
    // A batch that did not commit carries no note.
    const failed = setup([
      { status: 'error', error: { code: 'X', message: 'no', retryable: false } }
    ]);
    const outcome = await failed.writer.writeBatch(
      failed.batch({}, { ...ENGINE, ttl: true }),
      new AbortController().signal
    );
    expect(outcome).not.toHaveProperty('note');
  });

  it('an INSERT cancelled after the clear says that the table was cleared', async () => {
    const { writer, batch, sent } = setup([{}, { status: 'cancelled' }]);
    expect(
      await writer.writeBatch(
        batch({ clearFirst: true, strategy: 'drop-insert' }),
        new AbortController().signal
      )
    ).toEqual({ status: 'cancelled', message: 'The table was cleared and no row was written.' });
    expect(sent.map((prepared) => prepared.command)).toEqual(['TRUNCATE', 'INSERT']);
  });

  it('a failed clear says so, with the server text, and sends no INSERT', async () => {
    const { writer, batch, sent } = setup([
      {
        status: 'error',
        error: { code: '359', message: 'Table is in readonly mode', retryable: false }
      }
    ]);
    expect(
      await writer.writeBatch(
        batch({ clearFirst: true, strategy: 'drop-insert' }),
        new AbortController().signal
      )
    ).toEqual({
      status: 'failed',
      code: '359',
      message: 'The table was not cleared: Table is in readonly mode',
      namesNoValue: true
    });
    expect(sent.map((prepared) => prepared.command)).toEqual(['TRUNCATE']);
    // An INSERT's error can quote a value of the file: it keeps no such mark.
    const insert = setup([
      { status: 'error', error: { code: '27', message: 'Cannot parse', retryable: false } }
    ]);
    expect(await insert.writer.writeBatch(insert.batch(), new AbortController().signal)).toEqual({
      status: 'failed',
      code: '27',
      message: 'Cannot parse'
    });
  });

  it('a throw from the windows after the clear does not end the batch', async () => {
    const { writer, batch } = setup([{}, { affectedRows: '3' }], { afterWriteThrows: true });
    expect(
      await writer.writeBatch(
        batch({ clearFirst: true, strategy: 'drop-insert' }),
        new AbortController().signal
      )
    ).toEqual({ status: 'committed', rows: 3 });
  });

  it('a time is checked in the session zone of the table', async () => {
    const { writer, batch, sent } = setup([]);
    const engine: ChImportEngine = {
      ...ENGINE,
      columns: [{ name: 'at', type: 'DateTime', defaultKind: '', inKey: false }],
      timezone: 'Asia/Tokyo'
    };
    // 08:59:59 in Tokyo is 1969-12-31 23:59:59 UTC.
    expect(
      await writer.writeBatch(
        batch({ columns: ['at'], rows: [['1970-01-01 08:59:59']] }, engine),
        new AbortController().signal
      )
    ).toEqual({
      status: 'refused',
      rowIndex: 0,
      message:
        'at needs a time from 1970-01-01 00:00:00 to 2106-02-07 06:28:15 UTC. The server reads it in Asia/Tokyo.'
    });
    expect(sent).toEqual([]);
  });
});
