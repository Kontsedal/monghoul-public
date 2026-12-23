import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  heldLease,
  type PostgresqlLease
} from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlResultSchema } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import { PostgresqlTypeNames } from '@sidecar/providers/postgresql/run/postgresqlReads';
import {
  type PostgresqlWriteRun,
  PostgresqlWrites
} from '@sidecar/providers/postgresql/writes/postgresqlWrites';

/**
 * PostgresqlWrites over a fake client, so each branch after COMMIT can be forced. Every result is
 * checked against the strict schema.
 */

type CommitBehavior =
  { kind: 'tag'; tag: string | undefined } | { kind: 'never' } | { kind: 'error'; error: unknown };

function fakeClient(options: {
  commit: CommitBehavior;
  rows?: string[][];
  fields?: { name: string; dataTypeID: number; tableID: number; columnID: number }[];
  command?: string;
  rowCount?: number;
  statementMs?: number;
  /** The type-name read fails: as on the server, then every query but ROLLBACK TO fails. */
  typesFail?: boolean;
}) {
  const sent: string[] = [];
  let aborted = false;
  const client = {
    on() {},
    off() {},
    query(arg: any, _values?: unknown[]) {
      if (arg && typeof arg === 'object' && typeof arg.submit === 'function') {
        sent.push(`STATEMENT ${arg.text}`);
        setTimeout(() => {
          const fields = options.fields ?? [];
          for (const row of options.rows ?? []) arg.emit('row', row, { fields });
          arg.emit('end', {
            command: options.command ?? 'UPDATE',
            rowCount: options.rowCount ?? options.rows?.length ?? 0,
            fields
          });
        }, options.statementMs ?? 1);
        return arg;
      }
      const text = String(arg);
      sent.push(text.trim().split('\n')[0]!);
      if (aborted) {
        if (text.startsWith('ROLLBACK')) {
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
      if (options.typesFail && text.includes('pg_type')) {
        aborted = true;
        return Promise.reject(
          Object.assign(new Error('permission denied'), { severity: 'ERROR', code: '42501' })
        );
      }
      if (text.includes('application_name')) {
        return Promise.resolve({
          rows: [{ pid: 1, started: '1', xact: '1', version: 180000 }]
        });
      }
      if (text.includes('pg_type')) return Promise.resolve({ rows: [] });
      if (text === 'COMMIT') {
        const c = options.commit;
        if (c.kind === 'tag') return Promise.resolve({ command: c.tag, rows: [] });
        if (c.kind === 'never') return new Promise(() => {});
        return Promise.reject(c.error);
      }
      return Promise.resolve({ rows: [], command: text.split(' ')[0] });
    }
  };
  return { client, sent };
}

function harness(options: Parameters<typeof fakeClient>[0]) {
  const { client, sent } = fakeClient(options);
  const releases: boolean[] = [];
  const controls: string[] = [];
  const lease: PostgresqlLease = {
    client: client as never,
    connectionId: 'c',
    database: 'd',
    control: async () => {
      controls.push('control');
      return 'no-match' as never;
    },
    release: (reuse) => {
      releases.push(reuse);
    }
  };
  const leases = { acquire: async () => lease } as never;
  const writes = new PostgresqlWrites(leases, new PostgresqlTypeNames());
  return { writes, sent, releases, controls };
}

function run(over: Partial<PostgresqlWriteRun> = {}) {
  const phases: string[] = ['registered'];
  const r: PostgresqlWriteRun = {
    operationId: 'op-1',
    requestDigest: 'd',
    target: {
      connectionId: 'c',
      revision: 1,
      config: { queryTimeoutMs: 60_000, accessMode: 'read-write' } as never,
      password: undefined,
      sshPassword: undefined
    } as never,
    database: 'd',
    schema: null,
    text: 'UPDATE t SET v = 1 WHERE id = 1',
    statementClass: 'dml',
    command: 'UPDATE',
    resultLimit: 2,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    receipt: {
      markExecuting: () => {
        phases.push('executing');
        return true;
      },
      markCommitPending: () => {
        phases.push('commit-pending');
        return true;
      },
      settle: (outcome) => {
        phases.push(outcome);
        return true;
      }
    },
    ...over
  };
  return { r, phases };
}

function valid(result: SqlResult) {
  const parsed = postgresqlResultSchema.safeParse(result);
  if (!parsed.success) throw new Error(JSON.stringify(parsed.error.issues));
  return result;
}

const commits = (sent: string[]) => sent.filter((s) => s === 'COMMIT').length;

describe('after COMMIT went out', () => {
  it('tag COMMIT is committed, one COMMIT', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, rowCount: 1 });
    const { r, phases } = run();
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
    expect(commits(h.sent)).toBe(1);
    expect(phases).toEqual(['registered', 'executing', 'commit-pending', 'committed']);
  });

  it('tag ROLLBACK is rolled back', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'ROLLBACK' } });
    const { r, phases } = run();
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    expect(phases.at(-1)).toBe('rolled-back');
  });

  it('no reply by the deadline is unknown and the client ends', async () => {
    const h = harness({ commit: { kind: 'never' } });
    const { r, phases } = run({ deadlineAt: Date.now() + 100 });
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({ status: 'unknown', writeOutcome: 'unknown' });
    expect(h.releases).toEqual([false]);
    expect(phases.at(-1)).toBe('unknown');
  });

  it('a link error with no SQLSTATE is unknown', async () => {
    const h = harness({
      commit: { kind: 'error', error: new Error('Connection terminated unexpectedly') }
    });
    const { r } = run();
    expect(valid(await h.writes.run(r))).toMatchObject({ status: 'unknown' });
    expect(h.releases).toEqual([false]);
  });

  it('a class 08 SQLSTATE is unknown', async () => {
    const error = Object.assign(new Error('connection failure'), { code: '08006' });
    const h = harness({ commit: { kind: 'error', error } });
    expect(valid(await h.writes.run(run().r))).toMatchObject({ status: 'unknown' });
  });

  it('Z-EPIPE: a socket EPIPE error after COMMIT went out is unknown, not rolled back', async () => {
    const error = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', errno: -32 });
    const h = harness({ commit: { kind: 'error', error } });
    const { r, phases } = run();
    const result = valid(await h.writes.run(r));
    // COMMIT was sent and the link broke, so the outcome is not known.
    expect({
      status: result.status,
      phase: phases.at(-1),
      sqlState: result.error?.sqlState
    }).toEqual({
      status: 'unknown',
      phase: 'unknown',
      sqlState: undefined
    });
  });

  it('a stop after COMMIT went out sends no cancel and stays committed', async () => {
    const stop = new AbortController();
    const h = harness({ commit: { kind: 'never' } });
    let resolveCommit: (() => void) | undefined;
    // COMMIT answers 50 ms after it went out; the stop comes at 10 ms.
    (h as any).sent;
    const { r } = run({
      signal: stop.signal,
      onCommitSent: () => {
        setTimeout(() => stop.abort(), 10);
      }
    });
    const fake = fakeClient({ commit: { kind: 'tag', tag: 'COMMIT' } });
    const original = fake.client.query.bind(fake.client);
    fake.client.query = (arg: any, values?: unknown[]) => {
      if (arg === 'COMMIT') {
        fake.sent.push('COMMIT');
        return new Promise((resolve) => {
          resolveCommit = () => resolve({ command: 'COMMIT', rows: [] });
          setTimeout(() => resolveCommit?.(), 50);
        }) as never;
      }
      return original(arg, values);
    };
    const controls: string[] = [];
    const lease: PostgresqlLease = {
      client: fake.client as never,
      connectionId: 'c',
      database: 'd',
      control: async () => {
        controls.push('control');
        return 'no-match' as never;
      },
      release: () => {}
    };
    const writes = new PostgresqlWrites({ acquire: async () => lease } as never);
    const result = valid(await writes.run(r));
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
    expect(controls).toEqual([]);
    expect(commits(fake.sent)).toBe(1);
  });
});

describe('before COMMIT', () => {
  it('a recheck refusal sends no COMMIT and rolls back', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' } });
    const { r, phases } = run({ beforeCommit: () => 'changed' });
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'WRITE_NOT_COMMITTED' }
    });
    expect(commits(h.sent)).toBe(0);
    expect(h.sent).toContain('ROLLBACK');
    expect(phases.at(-1)).toBe('rolled-back');
  });

  it('a commit-pending that fails sends no COMMIT', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' } });
    const { r } = run();
    r.receipt.markCommitPending = () => false;
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'WRITE_NOT_RECORDED' }
    });
    expect(commits(h.sent)).toBe(0);
  });

  it('a commit-pending that throws sends no COMMIT', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' } });
    const { r } = run();
    r.receipt.markCommitPending = () => {
      throw new Error('disk');
    };
    const result = valid(await h.writes.run(r));
    expect(result).toMatchObject({
      writeOutcome: 'rolled-back',
      error: { code: 'WRITE_NOT_RECORDED' }
    });
    expect(commits(h.sent)).toBe(0);
  });

  it('the deadline at the boundary sends no COMMIT', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, statementMs: 80 });
    const { r } = run({ deadlineAt: Date.now() + 40 });
    const result = valid(await h.writes.run(r));
    expect(result.writeOutcome).toBe('rolled-back');
    expect(commits(h.sent)).toBe(0);
  });
});

describe('the RETURNING collector', () => {
  const fields = [
    { name: 'id', dataTypeID: 23, tableID: 0, columnID: 0 },
    { name: 'v', dataTypeID: 25, tableID: 0, columnID: 0 }
  ];
  it('keeps the cap, counts the rest, asks no rerun', async () => {
    const rows = Array.from({ length: 7 }, (_, i) => [String(i), 'x']);
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, rows, fields, rowCount: 7 });
    const result = valid(await h.writes.run(run().r));
    const payload = result.payload as any;
    expect(payload.rows).toHaveLength(2);
    expect(payload.completeness).toMatchObject({ rowsComplete: false, rerunRequired: false });
    expect(result.affectedRows).toBe('7');
  });
  it('zero-row RETURNING keeps its columns', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, rows: [], fields, rowCount: 0 });
    const result = valid(await h.writes.run(run().r));
    expect((result.payload as any).columns.map((c: any) => c.name)).toEqual(['id', 'v']);
  });
  it('a byte budget cuts the kept rows and the write still commits', async () => {
    const big = 'y'.repeat(900_000);
    const rows = Array.from({ length: 30 }, (_, i) => [String(i), big]);
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, rows, fields, rowCount: 30 });
    const result = valid(await h.writes.run(run({ resultLimit: 1000 }).r));
    expect(result.writeOutcome).toBe('committed');
    const payload = result.payload as any;
    expect(payload.rows.length).toBeLessThan(30);
    expect(payload.completeness.rerunRequired).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThanOrEqual(8 * 1024 * 1024);
  });
  it('a failed type-name read does not roll the write back', async () => {
    const h = harness({
      commit: { kind: 'tag', tag: 'COMMIT' },
      rows: [['1', 'x']],
      fields,
      rowCount: 1,
      typesFail: true
    });
    const result = valid(await h.writes.run(run().r));
    // The type read must not abort the transaction: the write would roll back with 25P02.
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
    expect(h.sent).toContain('ROLLBACK TO SAVEPOINT monghoul_types');
    expect(commits(h.sent)).toBe(1);
  });
});

describe('a held lease', () => {
  const heldOf = (h: ReturnType<typeof harness>) => {
    const done: boolean[] = [];
    const lease: PostgresqlLease = {
      client: (h as unknown as { client: unknown }).client as never,
      connectionId: 'c',
      database: 'd',
      control: async () => 'no-match' as never,
      release: () => {
        throw new Error('only the holder ends a held lease');
      }
    };
    return { held: { lease, done: (clean: boolean) => done.push(clean) }, done };
  };

  it('the normal run still sends DISCARD ALL and releases its own lease', async () => {
    const h = harness({ commit: { kind: 'tag', tag: 'COMMIT' }, rowCount: 1 });
    await h.writes.run(run().r);
    expect(h.sent).toContain('DISCARD ALL');
    expect(h.releases).toEqual([true]);
  });

  it('a commit on a held lease keeps the session: no DISCARD ALL, the holder hears clean', async () => {
    const { client, sent } = fakeClient({ commit: { kind: 'tag', tag: 'COMMIT' }, rowCount: 1 });
    const writes = new PostgresqlWrites(
      { acquire: async () => Promise.reject(new Error('no acquire')) } as never,
      new PostgresqlTypeNames()
    );
    const { held, done } = heldOf({ client } as never);
    const { r, phases } = run();
    const result = valid(await writes.run(r, held));
    expect(result).toMatchObject({ status: 'success', writeOutcome: 'committed' });
    expect(sent).not.toContain('DISCARD ALL');
    expect(sent.filter((s) => s === 'COMMIT')).toHaveLength(1);
    expect(done).toEqual([true]);
    expect(phases.at(-1)).toBe('committed');
  });

  it('a rollback at COMMIT on a held lease keeps the session too', async () => {
    const { client, sent } = fakeClient({ commit: { kind: 'tag', tag: 'ROLLBACK' } });
    const writes = new PostgresqlWrites({} as never, new PostgresqlTypeNames());
    const { held, done } = heldOf({ client } as never);
    const result = valid(await writes.run(run().r, held));
    expect(result).toMatchObject({ writeOutcome: 'rolled-back' });
    expect(sent).not.toContain('DISCARD ALL');
    expect(done).toEqual([true]);
  });

  it('a stop before the start hands the held lease back clean and sends nothing', async () => {
    const { client, sent } = fakeClient({ commit: { kind: 'tag', tag: 'COMMIT' } });
    const writes = new PostgresqlWrites({} as never, new PostgresqlTypeNames());
    const { held, done } = heldOf({ client } as never);
    const stop = new AbortController();
    stop.abort();
    const result = valid(await writes.run(run({ signal: stop.signal }).r, held));
    expect(result).toMatchObject({ writeOutcome: 'not-dispatched' });
    expect(sent).toEqual([]);
    expect(done).toEqual([true]);
  });

  it('heldLease reports once, and marks the session kept', () => {
    const done: boolean[] = [];
    const lease = heldLease({
      lease: { client: {} as never, connectionId: 'c', database: 'd' } as never,
      done: (clean) => done.push(clean)
    });
    lease.release(false);
    lease.release(true);
    expect(done).toEqual([false]);
    expect(lease.keepsSession).toBe(true);
  });
});
