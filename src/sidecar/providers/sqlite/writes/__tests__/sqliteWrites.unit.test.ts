import { describe, expect, it } from 'bun:test';
import {
  ROW_CONFLICT,
  SCHEMA_CHANGED,
  WRITE_NOT_COMMITTED,
  WRITE_NOT_RECORDED,
  WRITE_OUTCOME_UNKNOWN
} from '@shared/providers/providerErrors';
import { IMPORT_TABLE_CHANGED_TEXT } from '@shared/providers/sql/sqlTableImport';
import { QueryCancelledError, QueryTimeoutError } from '@sidecar/providers/run/abortReasons';
import type { SqliteLease, SqliteTarget } from '@sidecar/providers/sqlite/host/sqliteContexts';
import {
  SqliteHostEnded,
  SqliteHostFailure,
  type SqliteHostProcess
} from '@sidecar/providers/sqlite/host/sqliteHostProcess';
import type {
  SqliteApplyAnswer,
  SqliteBatchRequest
} from '@sidecar/providers/sqlite/host/sqliteHostProtocol';
import {
  SQLITE_ROW_CONFLICT_TEXT,
  SQLITE_SCHEMA_CHANGED_TEXT,
  SQLITE_STOPPED_AFTER_SEND_TEXT,
  type SqliteWriteRun,
  SqliteWrites
} from '@sidecar/providers/sqlite/writes/sqliteWrites';

/**
 * The SQLite write executor's point of no return, with a host faked at the lease seam: a write is
 * sent once or not at all, a refusal before the send leaves it `not-dispatched`, SQLite's error
 * after the send is `rolled-back`, and a host that ends after the send is `unknown`. The receipt
 * moves through its steps in that order.
 */

const TARGET: SqliteTarget = {
  connectionId: 'c1',
  revision: 1,
  config: {
    version: 1,
    path: '/data/app.db',
    queryTimeoutMs: 2500,
    resultCap: 100,
    accessMode: 'read-write'
  },
  password: undefined,
  sshPassword: undefined
};

/** What one run did: the receipt steps, the requests sent and how the host came back. */
interface Trace {
  steps: string[];
  sent: unknown[];
  released: boolean[];
}

/**
 * A host that answers each request with `answer`, or throws what it gives. A release with `kill`
 * ends it, as a real kill does: `answer` sees that through `killed`.
 */
function fakeLease(
  trace: Trace,
  answer: (request: unknown, killed: AbortSignal) => Promise<unknown>,
  signal = new AbortController().signal
): SqliteLease {
  const kill = new AbortController();
  const host = {
    request: (request: unknown) => {
      trace.sent.push(request);
      return answer(request, kill.signal);
    }
  } as unknown as SqliteHostProcess;
  return {
    host,
    signal,
    release: (killed = false) => {
      trace.released.push(killed);
      if (killed) kill.abort();
    }
  };
}

function writeRun(
  trace: Trace,
  over: Partial<SqliteWriteRun> = {},
  receipt: Partial<SqliteWriteRun['receipt']> = {}
): SqliteWriteRun {
  return {
    operationId: 'op-1',
    requestDigest: 'digest',
    target: TARGET,
    text: 'UPDATE t SET n = 1',
    params: [],
    statementClass: 'dml',
    command: 'UPDATE',
    resultLimit: 100,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    receipt: {
      markExecuting: () => {
        trace.steps.push('executing');
        return true;
      },
      markCommitPending: () => {
        trace.steps.push('commit-pending');
        return true;
      },
      settle: (outcome) => {
        trace.steps.push(outcome);
        return true;
      },
      ...receipt
    },
    ...over
  };
}

const newTrace = (): Trace => ({ steps: [], sent: [], released: [] });

function writes(lease: SqliteLease | (() => Promise<SqliteLease>)) {
  return new SqliteWrites({
    lease: async () => (typeof lease === 'function' ? lease() : lease)
  });
}

const answers = (value: unknown) => async () => value;

describe('a SQLite write that SQLite answers', () => {
  it('commits, counts the rows and records each receipt step in order', async () => {
    const trace = newTrace();
    let sentAt = -1;
    const result = await writes(
      fakeLease(trace, answers({ changes: 2, lastInsertRowid: '0' }))
    ).run(writeRun(trace, { onSent: () => (sentAt = trace.steps.length) }));

    expect(result).toMatchObject({
      status: 'success',
      writeOutcome: 'committed',
      affectedRows: '2',
      payload: { kind: 'command', command: 'UPDATE', affectedRows: '2' }
    });
    expect(trace.steps).toEqual(['executing', 'commit-pending', 'committed']);
    // The send comes after the receipt says commit-pending.
    expect(sentAt).toBe(2);
    expect(trace.sent).toHaveLength(1);
    expect(trace.released).toEqual([false]);
    expect('notices' in result).toBe(false);
  });

  it('answers the rows of a write with RETURNING, in the bounds of a read', async () => {
    const trace = newTrace();
    const returned = {
      columns: [{ name: 'id', declaredType: 'INTEGER' }],
      rows: [[{ kind: 'integer', text: '41' }], [{ kind: 'integer', text: '42' }]],
      more: false
    };
    const result = await writes(
      fakeLease(trace, answers({ changes: 2, lastInsertRowid: '42', returned }))
    ).run(writeRun(trace, { text: 'INSERT INTO t (n) VALUES (1), (2) RETURNING id' }));

    expect(result).toMatchObject({ status: 'success', affectedRows: '2' });
    const payload = (result as { payload: { kind: string; rows: unknown[] } }).payload;
    expect(payload.kind).not.toBe('command');
    expect(payload.rows).toHaveLength(2);
    expect(trace.sent).toEqual([
      {
        op: 'run',
        sql: 'INSERT INTO t (n) VALUES (1), (2) RETURNING id',
        params: [],
        cap: 100,
        budgetBytes: expect.any(Number)
      }
    ]);
  });

  it('ends the host after a DDL, and gives no row count', async () => {
    const trace = newTrace();
    const result = await writes(
      fakeLease(trace, answers({ changes: 7, lastInsertRowid: '0' }))
    ).run(writeRun(trace, { statementClass: 'ddl', command: 'CREATE' }));

    expect(result).toMatchObject({ status: 'success', affectedRows: null });
    expect(trace.released).toEqual([true]);
  });

  it('warns when the write committed but its outcome could not be recorded', async () => {
    const trace = newTrace();
    const result = await writes(
      fakeLease(trace, answers({ changes: 1, lastInsertRowid: '0' }))
    ).run(
      writeRun(
        trace,
        {},
        {
          settle: () => {
            throw new Error('the store is read-only');
          }
        }
      )
    );

    expect(result).toMatchObject({
      status: 'success',
      writeOutcome: 'committed',
      notices: [
        {
          severity: 'WARNING',
          message: 'SQLite ran this write, but Monghoul could not record its outcome.'
        }
      ]
    });
  });

  it("rolls back on SQLite's refusal, with SQLite's code", async () => {
    const trace = newTrace();
    const result = await writes(
      fakeLease(trace, async () => {
        throw new SqliteHostFailure('SQLITE_CONSTRAINT_UNIQUE', 'UNIQUE constraint failed: t.n');
      })
    ).run(writeRun(trace));

    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'rolled-back',
      error: {
        code: 'DATABASE_ERROR',
        message: 'UNIQUE constraint failed: t.n',
        serverCodeName: 'SQLITE_CONSTRAINT_UNIQUE'
      }
    });
    expect(trace.steps).toEqual(['executing', 'commit-pending', 'rolled-back']);
    expect(trace.released).toEqual([false]);
  });
});

describe('a SQLite write that does not go out', () => {
  it('says why when no host could open the file, and sends nothing', async () => {
    const trace = newTrace();
    const result = await writes(async () => {
      throw new SqliteHostFailure('SQLITE_CANTOPEN', 'unable to open database file');
    }).run(writeRun(trace));

    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { message: 'unable to open database file', serverCodeName: 'SQLITE_CANTOPEN' }
    });
    expect(trace.steps).toEqual(['not-dispatched']);
  });

  it('is cancelled, with the stop reason, when a newer run stops it while it waits for a host', async () => {
    const trace = newTrace();
    const stop = new AbortController();
    stop.abort(new QueryCancelledError('superseded'));
    const result = await writes(async () => {
      throw stop.signal.reason;
    }).run(writeRun(trace, { signal: stop.signal }));

    expect(result).toMatchObject({
      status: 'cancelled',
      writeOutcome: 'not-dispatched',
      cancellation: { reason: 'superseded', confirmation: 'not-dispatched' }
    });
    expect(trace.steps).toEqual(['not-dispatched']);
  });

  it("is cancelled by the user's Stop that came before the send", async () => {
    const trace = newTrace();
    const stop = new AbortController();
    stop.abort();
    const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
      writeRun(trace, { signal: stop.signal })
    );

    expect(result).toMatchObject({
      status: 'cancelled',
      cancellation: { reason: 'user', confirmation: 'not-dispatched' }
    });
    expect(trace.sent).toEqual([]);
    expect(trace.released).toEqual([false]);
  });

  it('is a time-limit error when the deadline stopped it before the send', async () => {
    const trace = newTrace();
    const stop = new AbortController();
    stop.abort(new QueryTimeoutError(2500));
    const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
      writeRun(trace, { signal: stop.signal })
    );

    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: {
        code: 'QUERY_TIMEOUT',
        message: 'The query passed its time limit of 2500 ms before it went out.'
      }
    });
    expect(trace.sent).toEqual([]);
  });

  it('is not sent when the deadline passed while it waited for a host', async () => {
    const trace = newTrace();
    const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
      writeRun(trace, { deadlineAt: Date.now() - 1 })
    );

    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: 'QUERY_TIMEOUT' }
    });
    expect(trace.sent).toEqual([]);
    expect(trace.steps).toEqual(['not-dispatched']);
  });

  it('is not sent when the final recheck refuses it, and says the recheck text', async () => {
    const trace = newTrace();
    let sent = false;
    const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
      writeRun(trace, {
        beforeSend: () => 'The connection is read-only now.',
        onSent: () => {
          sent = true;
        }
      })
    );

    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: WRITE_NOT_COMMITTED, message: 'The connection is read-only now.' }
    });
    expect([sent, trace.sent]).toEqual([false, []]);
  });

  it('is not sent when its receipt cannot say executing', async () => {
    const trace = newTrace();
    const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
      writeRun(trace, {}, { markExecuting: () => false })
    );

    expect(result).toMatchObject({
      writeOutcome: 'not-dispatched',
      error: {
        code: WRITE_NOT_RECORDED,
        message: 'The write was not sent: its record could not be saved.'
      }
    });
    expect(trace.sent).toEqual([]);
  });

  it('is rolled back, not sent, when its receipt cannot say commit-pending', async () => {
    const refused = () => false;
    const failed = () => {
      throw new Error('disk full');
    };
    for (const markCommitPending of [refused, failed]) {
      const trace = newTrace();
      const result = await writes(fakeLease(trace, answers({ changes: 1 }))).run(
        writeRun(trace, {}, { markCommitPending })
      );

      expect(result).toMatchObject({
        writeOutcome: 'rolled-back',
        error: { code: WRITE_NOT_RECORDED }
      });
      expect(trace.steps).toEqual(['executing', 'rolled-back']);
      expect(trace.sent).toEqual([]);
    }
  });
});

describe('a SQLite write whose host ends after the send', () => {
  it('is unknown, kills the host and is never sent again, when the host crashes', async () => {
    const trace = newTrace();
    const result = await writes(
      fakeLease(trace, async () => {
        throw new SqliteHostEnded(false);
      })
    ).run(writeRun(trace));

    expect(result).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: WRITE_OUTCOME_UNKNOWN }
    });
    expect((result as { error: { message: string } }).error.message).toStartWith(
      'The SQLite process ended after the write went out.'
    );
    expect(trace.steps).toEqual(['executing', 'commit-pending', 'unknown']);
    expect(trace.sent).toHaveLength(1);
    expect(trace.released.at(-1)).toBe(true);
  });

  /** A host whose statement runs until the host is killed. */
  const untilKilled = async (_request: unknown, killed: AbortSignal) =>
    new Promise((_resolve, reject) => {
      killed.addEventListener('abort', () => reject(new SqliteHostEnded(true)), { once: true });
    });

  it('is unknown, with the Stop text, when Stop comes after the send, and Stop kills the host', async () => {
    const trace = newTrace();
    const stop = new AbortController();
    const running = writes(fakeLease(trace, untilKilled)).run(
      writeRun(trace, { signal: stop.signal, onSent: () => queueMicrotask(() => stop.abort()) })
    );
    const result = await running;

    expect(result).toMatchObject({
      status: 'unknown',
      error: { code: WRITE_OUTCOME_UNKNOWN, message: SQLITE_STOPPED_AFTER_SEND_TEXT }
    });
    // The Stop kills the host at once; the release after the answer is a second, no-op call.
    expect(trace.released[0]).toBe(true);
  });

  it('is unknown, with the time-limit text, when the deadline comes after the send', async () => {
    const trace = newTrace();
    const stop = new AbortController();
    const result = await writes(fakeLease(trace, untilKilled)).run(
      writeRun(trace, {
        signal: stop.signal,
        onSent: () => queueMicrotask(() => stop.abort(new QueryTimeoutError(2500)))
      })
    );

    expect((result as { error: { message: string } }).error.message).toStartWith(
      'The write passed its time limit after it went out.'
    );
  });
});

describe('a SQLite grid or import batch', () => {
  const gridBatch: SqliteBatchRequest = {
    op: 'applyBatch',
    table: 't',
    factsHash: 'a'.repeat(64),
    key: { kind: 'rowid' },
    statements: [
      { kind: 'update', sql: 'UPDATE t SET n = ? WHERE rowid = ?', values: [1] },
      { kind: 'insert', sql: 'INSERT INTO t (n) VALUES (?)', values: [2] }
    ]
  };
  const importBatch: SqliteBatchRequest = {
    op: 'importRows',
    table: 't',
    factsHash: 'a'.repeat(64),
    clear: false,
    sql: 'INSERT INTO t (n) VALUES (?)',
    rows: [[1]]
  };

  type BatchResult = Record<string, unknown> & {
    error: { message: string } & Record<string, unknown>;
  };

  async function runBatch(batch: SqliteBatchRequest, applied: SqliteApplyAnswer) {
    const trace = newTrace();
    const result = await writes(fakeLease(trace, answers(applied))).run(
      writeRun(trace, { batch, command: 'UPDATE' })
    );
    return { trace, result: result as unknown as BatchResult };
  }

  it('sends the batch in place of the text, and counts what it changed', async () => {
    const { trace, result } = await runBatch(gridBatch, { outcome: 'committed', affected: 2 });
    expect(trace.sent).toEqual([gridBatch]);
    expect(result).toMatchObject({ status: 'success', affectedRows: '2' });
  });

  it('names the changed row of a grid batch, and the row an insert could not add', async () => {
    const update = await runBatch(gridBatch, { outcome: 'conflict', index: 0 });
    const insert = await runBatch(gridBatch, { outcome: 'conflict', index: 1 });

    expect(update.result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: ROW_CONFLICT, message: SQLITE_ROW_CONFLICT_TEXT, changeIndex: 0 }
    });
    expect(insert.result).toMatchObject({
      error: {
        code: ROW_CONFLICT,
        message: 'This new row was not added, so nothing was applied.',
        changeIndex: 1
      }
    });
    expect(update.trace.steps.at(-1)).toBe('rolled-back');
  });

  it('says that an import row added nothing', async () => {
    const { result } = await runBatch(importBatch, { outcome: 'conflict', index: 0 });
    expect(result.error.message).toStartWith('SQLite added no row for this row');
  });

  it('says that the table changed, in the words of a grid edit or of an import', async () => {
    const grid = await runBatch(gridBatch, { outcome: 'schema-changed' });
    const imported = await runBatch(importBatch, { outcome: 'schema-changed' });

    expect(grid.result.error).toEqual({
      code: SCHEMA_CHANGED,
      message: SQLITE_SCHEMA_CHANGED_TEXT,
      retryable: false
    });
    expect(imported.result.error.message).toBe(IMPORT_TABLE_CHANGED_TEXT);
  });

  it("gives SQLite's refusal its code and change, and drops a code too long to be one", async () => {
    const named = await runBatch(gridBatch, {
      outcome: 'failed',
      index: 1,
      code: 'SQLITE_CONSTRAINT_NOTNULL',
      message: 'NOT NULL constraint failed: t.n'
    });
    const clear = await runBatch(importBatch, {
      outcome: 'failed',
      index: -1,
      code: 'X'.repeat(65),
      message: 'Clearing this table would delete rows of other tables.'
    });

    expect(named.result.error).toEqual({
      code: 'DATABASE_ERROR',
      message: 'NOT NULL constraint failed: t.n',
      retryable: false,
      serverCodeName: 'SQLITE_CONSTRAINT_NOTNULL',
      changeIndex: 1
    });
    expect(clear.result.error).toEqual({
      code: 'DATABASE_ERROR',
      message: 'Clearing this table would delete rows of other tables.',
      retryable: false
    });
  });
});
