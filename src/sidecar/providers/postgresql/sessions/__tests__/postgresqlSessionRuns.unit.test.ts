import { describe, expect, it } from 'bun:test';
import type {
  HeldLease,
  PostgresqlLease
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { PostgresqlTypeNames } from '@sidecar/providers/postgresql/run/postgresqlReads';
import {
  READ_WROTE_TEXT,
  runInSession,
  type SessionRunDeps,
  type SessionRunInput
} from '@sidecar/providers/postgresql/sessions/postgresqlSessionRuns';
import type { ProviderRunContext } from '@sidecar/providers/run/queryRunTypes';
import { decodeSqlResult } from '@sidecar/providers/sql/run/sqlResultCodecs';

/**
 * A statement in a tab's open transaction over a fake session and client: the order of the queries,
 * a savepoint per statement, a write's `pending` result, one receipt per transaction, and a failed
 * statement that rolls back to its savepoint and keeps the transaction.
 */

const FIELD = {
  name: 'v',
  tableID: 0,
  columnID: 0,
  dataTypeID: 25,
  dataTypeSize: -1,
  dataTypeModifier: -1,
  format: 'text'
};

function fakeClient(
  options: {
    fail?: string;
    stopAt?: string;
    readWrites?: boolean;
    moveWrites?: boolean;
    typesFail?: boolean;
    /** The tag a statement that is no SELECT ends with; INSERT when absent. */
    tag?: string;
  } = {}
) {
  const sent: string[] = [];
  let stopped: (() => void) | null = null;
  /** The type read failed: as on the server, every query but ROLLBACK TO fails with 25P02. */
  let aborted = false;
  const client = {
    query(arg: any) {
      if (arg && typeof arg === 'object' && typeof arg.submit === 'function') {
        const text = String(arg.text);
        sent.push(text);
        if (text === options.stopAt) {
          // The server's cancel ends it with 57014, as a real Stop does.
          stopped = () =>
            arg.emit(
              'error',
              Object.assign(new Error('canceling statement due to user request'), {
                severity: 'ERROR',
                code: '57014'
              })
            );
          return arg;
        }
        setTimeout(() => {
          if (options.readWrites && text.startsWith('SELECT write_items')) {
            // The server refuses a write in a read-only transaction.
            arg.emit(
              'error',
              Object.assign(new Error('cannot execute TRUNCATE TABLE in a read-only transaction'), {
                severity: 'ERROR',
                code: '25006'
              })
            );
          } else if (text === options.fail) {
            arg.emit(
              'error',
              Object.assign(new Error('duplicate key'), { severity: 'ERROR', code: '23505' })
            );
          } else if (text.startsWith('SELECT')) {
            arg.emit('row', ['1'], { fields: [FIELD] });
            arg.emit('end', { command: 'SELECT', rowCount: 1, fields: [FIELD] });
          } else {
            arg.emit('end', { command: options.tag ?? 'INSERT', rowCount: 2, fields: [] });
          }
        }, 1);
        return arg;
      }
      const text = String(arg);
      sent.push(text.includes('application_name') ? 'beginRunSession' : text);
      if (aborted) {
        if (text.startsWith('ROLLBACK TO SAVEPOINT')) {
          aborted = false;
          return Promise.resolve({ rows: [] });
        }
        return Promise.reject(
          Object.assign(new Error('current transaction is aborted'), {
            severity: 'ERROR',
            code: '25P02'
          })
        );
      }
      if (options.moveWrites && text.startsWith('MOVE FORWARD')) {
        // A later window's MOVE runs the read's function again, and the server refuses its write.
        return Promise.reject(
          Object.assign(new Error('cannot execute TRUNCATE TABLE in a read-only transaction'), {
            severity: 'ERROR',
            code: '25006'
          })
        );
      }
      if (options.typesFail && text.includes('pg_type')) {
        aborted = true;
        return Promise.reject(
          Object.assign(new Error('permission denied'), { severity: 'ERROR', code: '42501' })
        );
      }
      if (text.includes('application_name')) {
        return Promise.resolve({ rows: [{ pid: 7, started: '1', xact: '2', version: 180000 }] });
      }
      if (text.includes('client_encoding')) return Promise.resolve({ rows: [{ e: 'UTF8' }] });
      return Promise.resolve({ rows: [] });
    }
  };
  return { client, sent, cancel: () => stopped?.() };
}

function setup(
  options: {
    fail?: string;
    stopAt?: string;
    register?: boolean;
    session?: boolean;
    readWrites?: boolean;
    moveWrites?: boolean;
    typesFail?: boolean;
    tag?: string;
  } = {}
) {
  const fake = fakeClient(options);
  /** The tabs whose transaction ran a statement that changes the catalog. */
  const catalogChanges: string[] = [];
  const done: boolean[] = [];
  const receipts: string[] = [];
  const counts: (string | null)[] = [];
  let receiptId: string | null = null;
  let savepoints = 0;
  /** What the server cancel matched: only the run's own pid and times end the statement. */
  const cancels: unknown[][] = [];
  const control = {
    query: (text: string, values?: unknown[]) => {
      if (text.includes('pg_cancel_backend')) {
        cancels.push(values ?? []);
        fake.cancel();
        return Promise.resolve({ rows: [{ sent: true }] });
      }
      return Promise.resolve({ rows: [] });
    }
  };
  const lease = {
    client: fake.client,
    connectionId: 'p',
    database: 'shop',
    // The real cancel goes through the control client.
    control: async (use: (client: unknown) => Promise<unknown>) => use(control),
    release: () => {}
  } as unknown as PostgresqlLease;
  const deps: SessionRunDeps = {
    sessions: {
      take: async () => {
        if (options.session === false) {
          throw Object.assign(new Error('No transaction is open in this tab.'), {
            code: 'SESSION_NONE'
          });
        }
        return { lease, done: (clean: boolean) => done.push(clean) } as HeldLease;
      },
      nextSavepoint: () => `monghoul_q${++savepoints}`,
      receiptOf: () => receiptId,
      setReceipt: (_tab, id) => {
        receiptId = id;
      },
      addCount: (_tab, rows) => counts.push(rows),
      markCatalogChanged: (tab) => catalogChanges.push(tab)
    },
    writeReceipts: {
      register: (registration) => {
        receipts.push(`register ${registration.operationId} ${registration.transaction}`);
        return { registered: options.register !== false, receipt: registration as never };
      },
      markExecuting: (id) => {
        receipts.push(`executing ${id}`);
        return true;
      }
    },
    typeNames: new PostgresqlTypeNames(),
    newOperationId: () => 'op-txn',
    versionGate: () => null
  };
  return { deps, fake, done, receipts, counts, cancels, catalogChanges };
}

const inputOf = (
  text: string,
  statementClass: 'read' | 'dml' | 'ddl',
  command = statementClass === 'read' ? 'SELECT' : 'INSERT'
): SessionRunInput => ({
  tabId: 'tab-1',
  profile: { id: 'p', target: { connectionId: 'p', revision: 1 } as never },
  configRevision: 1,
  request: {
    version: 1,
    providerId: 'postgresql',
    kind: 'sql',
    database: 'shop',
    schema: null,
    text,
    parameters: []
  },
  policy: {
    statementClass,
    command,
    requestRevision: 2
  },
  executionOptions: { resultLimit: 1000 }
});

const ctxOf = (controller = new AbortController()) =>
  ({
    operationId: 'op-1',
    signal: controller.signal,
    deadlineAt: Date.now() + 60_000
  }) as unknown as ProviderRunContext;

describe('runInSession', () => {
  it('runs a read in its own savepoint and answers its rows', async () => {
    const { deps, fake, done, receipts } = setup();
    const result = await runInSession(deps, inputOf('SELECT 1', 'read'), ctxOf(), 'd');
    // The type names come from the catalog in between; the order of the session's own queries:
    expect(fake.sent.filter((text) => !text.includes('pg_type'))).toEqual([
      'beginRunSession',
      expect.stringMatching(/statement_timeout/),
      'SAVEPOINT monghoul_q1',
      // A read is read only inside its savepoint, and ROLLBACK TO ends the mode.
      'SET LOCAL transaction_read_only = on',
      'SELECT 1',
      expect.stringMatching(/client_encoding/),
      // The type names are read in a savepoint of their own.
      'SAVEPOINT monghoul_types',
      'RELEASE SAVEPOINT monghoul_types',
      'ROLLBACK TO SAVEPOINT monghoul_q1',
      'RELEASE SAVEPOINT monghoul_q1'
    ]);
    expect(result.inTransaction).toBe(true);
    expect(result).toMatchObject({ status: 'success', command: 'SELECT' });
    expect(result.payload?.kind === 'tabular' && result.payload.rows).toEqual([['1']]);
    expect(decodeSqlResult(result)).toEqual(result as never);
    expect(done).toEqual([true]);
    expect(receipts).toEqual([]);
  });

  it('a failed type-name read keeps the statement and the transaction', async () => {
    const { deps, fake, done } = setup({ typesFail: true });
    const result = await runInSession(deps, inputOf('SELECT 1', 'read'), ctxOf(), 'd');
    // No 25P02: the read rolls back to its own savepoint, and the rows come with no type names.
    expect(result).toMatchObject({ status: 'success', command: 'SELECT' });
    expect(result.payload?.kind === 'tabular' && result.payload.rows).toEqual([['1']]);
    expect(fake.sent).toContain('ROLLBACK TO SAVEPOINT monghoul_types');
    expect(done).toEqual([true]);
  });

  it("a write is pending; the transaction's one receipt registers before the first write only", async () => {
    const { deps, fake, receipts, counts } = setup();
    const first = await runInSession(deps, inputOf('INSERT a', 'dml'), ctxOf(), 'd');
    expect(first).toMatchObject({ status: 'success', writeOutcome: 'pending', affectedRows: '2' });
    expect(decodeSqlResult(first)).toEqual(first as never);
    await runInSession(deps, inputOf('INSERT b', 'dml'), ctxOf(), 'd');
    expect(receipts).toEqual(['register op-txn true', 'executing op-txn']);
    expect(counts).toEqual(['2', '2']);
    expect(fake.sent.filter((text) => text.startsWith('SAVEPOINT'))).toEqual([
      'SAVEPOINT monghoul_q1',
      'SAVEPOINT monghoul_q2'
    ]);
  });

  it('a failed statement rolls back to its savepoint, and the transaction stays', async () => {
    const { deps, fake, done } = setup({ fail: 'INSERT a' });
    const result = await runInSession(deps, inputOf('INSERT a', 'dml'), ctxOf(), 'd');
    expect(result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    expect(fake.sent.slice(-2)).toEqual([
      'ROLLBACK TO SAVEPOINT monghoul_q1',
      'RELEASE SAVEPOINT monghoul_q1'
    ]);
    expect(fake.sent).not.toContain('ROLLBACK');
    expect(done).toEqual([true]);
  });

  it('a receipt that cannot register sends no write', async () => {
    const { deps, fake, done } = setup({ register: false });
    const result = await runInSession(deps, inputOf('INSERT a', 'dml'), ctxOf(), 'd');
    expect(result).toMatchObject({
      status: 'error',
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_RECORDED' }
    });
    expect(fake.sent).toEqual([]);
    expect(done).toEqual([true]);
  });

  it('a tab with no open transaction answers its refusal', async () => {
    const { deps } = setup({ session: false });
    const result = await runInSession(deps, inputOf('SELECT 1', 'read'), ctxOf(), 'd');
    expect(result).toMatchObject({ status: 'error', error: { code: 'SESSION_NONE' } });
  });

  it('a Stop rolls back to the savepoint and keeps the transaction', async () => {
    const { deps, fake, done, cancels } = setup({ stopAt: 'SELECT pg_sleep(9)' });
    const controller = new AbortController();
    const running = runInSession(
      deps,
      inputOf('SELECT pg_sleep(9)', 'read'),
      ctxOf(controller),
      'd'
    );
    await Bun.sleep(5);
    controller.abort();
    const result = await running;
    expect(result.status).toBe('cancelled');
    // The cancel the run sent matched its own backend, so the statement ended.
    expect(cancels).toEqual([[7, '1', '2', expect.any(String)]]);
    expect(fake.sent).toContain('ROLLBACK TO SAVEPOINT monghoul_q1');
    expect(fake.sent).not.toContain('ROLLBACK');
    expect(done).toEqual([true]);
  });

  it('a read that tries to write through a function is refused and rolls back to its savepoint', async () => {
    const { deps, fake, done } = setup({ readWrites: true });
    const result = await runInSession(deps, inputOf('SELECT write_items()', 'read'), ctxOf(), 'd');
    expect(result).toMatchObject({ status: 'error', error: { code: 'READ_WROTE' } });
    expect(fake.sent).toContain('ROLLBACK TO SAVEPOINT monghoul_q1');
    expect(done).toEqual([true]);
  });

  it('a later window whose MOVE meets a write through a function is refused the same way', async () => {
    const { deps, fake, done } = setup({ moveWrites: true });
    const input = inputOf('SELECT write_items()', 'read');
    input.executionOptions = { resultLimit: 1000, rowOffset: 2000 };
    const result = await runInSession(deps, input, ctxOf(), 'd');
    expect(result).toMatchObject({
      status: 'error',
      error: { code: 'READ_WROTE', message: READ_WROTE_TEXT }
    });
    expect(fake.sent).toContain('MOVE FORWARD 2000 IN monghoul_page_op_1');
    expect(fake.sent).toContain('ROLLBACK TO SAVEPOINT monghoul_q1');
    expect(done).toEqual([true]);
  });

  it('a SET and a write run with no read-only mode', async () => {
    const set = setup();
    await runInSession(set.deps, inputOf("SET work_mem = '8MB'", 'read', 'SET'), ctxOf(), 'd');
    expect(set.fake.sent).not.toContain('SET LOCAL transaction_read_only = on');
    const write = setup();
    await runInSession(write.deps, inputOf('INSERT a', 'dml'), ctxOf(), 'd');
    expect(write.fake.sent).not.toContain('SET LOCAL transaction_read_only = on');
  });
});

describe('a statement that changes the catalog in a transaction (2.2.0)', () => {
  it('a DDL that succeeds marks the transaction; DML does not', async () => {
    const ddl = setup({ tag: 'CREATE TABLE' });
    await runInSession(
      ddl.deps,
      inputOf('CREATE TABLE t (id int)', 'ddl', 'CREATE TABLE'),
      ctxOf(),
      'd'
    );
    expect(ddl.catalogChanges).toEqual(['tab-1']);
    const dml = setup();
    await runInSession(dml.deps, inputOf('INSERT a', 'dml'), ctxOf(), 'd');
    expect(dml.catalogChanges).toEqual([]);
  });

  it('a maintenance command does not mark it: it changes no object of the catalog', async () => {
    const analyze = setup({ tag: 'ANALYZE' });
    await runInSession(analyze.deps, inputOf('ANALYZE t', 'ddl', 'ANALYZE'), ctxOf(), 'd');
    expect(analyze.catalogChanges).toEqual([]);
  });

  it('a DDL that fails rolls back to its savepoint and does not mark it', async () => {
    const failed = setup({ fail: 'CREATE TABLE t (id int)', tag: 'CREATE TABLE' });
    const result = await runInSession(
      failed.deps,
      inputOf('CREATE TABLE t (id int)', 'ddl', 'CREATE TABLE'),
      ctxOf(),
      'd'
    );
    expect(result.status).toBe('error');
    expect(failed.catalogChanges).toEqual([]);
  });
});
