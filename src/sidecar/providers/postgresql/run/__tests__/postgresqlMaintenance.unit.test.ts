import { describe, expect, it } from 'bun:test';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { PostgresqlLease } from '@sidecar/providers/postgresql/client/postgresqlLeases';
import { postgresqlResultSchema } from '@sidecar/providers/postgresql/contract/postgresqlResult';
import {
  MAINTENANCE_PARTS_TEXT,
  POOLED_TEXT,
  PostgresqlMaintenance
} from '@sidecar/providers/postgresql/run/postgresqlMaintenance';
import type { PostgresqlWriteRun } from '@sidecar/providers/postgresql/writes/postgresqlWrites';

/**
 * The runner of the commands outside a transaction block over a fake client: no BEGIN,
 * session-level limits, the receipt's steps, the reset after, and what a failure says.
 */

function harness(
  options: { fail?: { code: string; message: string }; held?: boolean; pooled?: boolean } = {}
) {
  const sent: string[] = [];
  const values: unknown[][] = [];
  const client = {
    on() {},
    off() {},
    query(text: string, args?: unknown[]) {
      const first = String(text).trim().split('\n')[0]!;
      sent.push(first);
      values.push(args ?? []);
      if (String(text).includes('pg_index'))
        return Promise.resolve({ rows: [{ name: 's.dup_v' }] });
      if (first.includes('pg_backend_pid() AS pid')) {
        return Promise.resolve({ rows: [{ pid: options.pooled ? 8 : 7 }] });
      }
      if (first.includes('application_name')) {
        return Promise.resolve({ rows: [{ pid: 7, started: '11', xact: '12', version: 180000 }] });
      }
      if (/^(VACUUM|CREATE|REINDEX)/.test(first)) {
        if (options.fail)
          return Promise.reject(Object.assign(new Error(options.fail.message), options.fail));
        return Promise.resolve({ command: first.split(' ')[0], rows: [] });
      }
      return Promise.resolve({ rows: [] });
    }
  };
  const releases: boolean[] = [];
  const lease: PostgresqlLease = {
    client: client as never,
    connectionId: 'c',
    database: 'd',
    ...(options.held ? { keepsSession: true } : {}),
    control: async () => 'no-match' as never,
    release: (reuse) => {
      releases.push(reuse);
    }
  } as PostgresqlLease;
  const maintenance = new PostgresqlMaintenance({ acquire: async () => lease } as never);
  return { maintenance, sent, values, releases, lease };
}

function run(over: Partial<PostgresqlWriteRun> = {}, receipt: { executing?: boolean } = {}) {
  const phases: string[] = ['registered'];
  const r: PostgresqlWriteRun = {
    operationId: 'op-1',
    requestDigest: 'd',
    target: {
      connectionId: 'c',
      revision: 1,
      config: { queryTimeoutMs: 30_000, accessMode: 'read-write' } as never
    } as never,
    database: 'd',
    schema: null,
    text: 'VACUUM t',
    statementClass: 'ddl',
    command: 'VACUUM',
    resultLimit: 1,
    deadlineAt: Date.now() + 60_000,
    signal: new AbortController().signal,
    receipt: {
      markExecuting: () => {
        phases.push('executing');
        return receipt.executing !== false;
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

describe('a command outside a transaction', () => {
  it('sends no BEGIN, sets the limits for the session, records committed and discards after', async () => {
    const h = harness();
    const { r, phases } = run();
    const result = valid(await h.maintenance.run(r));
    expect(h.sent.some((text) => /BEGIN|SAVEPOINT|COMMIT/.test(text))).toBe(false);
    expect(h.sent[0]).toMatch(/set_config\('statement_timeout', \$1, false\)/);
    // The run session's settings last for the session: the third value is false.
    expect(h.values[1]?.[2]).toBe(false);
    expect(h.sent.slice(2)).toEqual([
      'SELECT pg_catalog.pg_backend_pid() AS pid',
      'VACUUM t',
      'DISCARD ALL'
    ]);
    expect(phases).toEqual(['registered', 'executing', 'commit-pending', 'committed']);
    expect(result).toMatchObject({
      status: 'success',
      writeOutcome: 'committed',
      noTransaction: true,
      payload: { kind: 'command', command: 'VACUUM' }
    });
    expect(h.releases).toEqual([true]);
  });

  it("a script's lease keeps its session: RESET ALL, not DISCARD ALL", async () => {
    const h = harness({ held: true });
    const { r } = run();
    await h.maintenance.run(r, { lease: h.lease, done: () => {} } as never);
    expect(h.sent.at(-1)).toBe('RESET ALL');
  });

  it('a failed VACUUM is rolled-back with the server message; a failed index form is unknown and names the parts', async () => {
    const vacuum = harness({ fail: { code: '42P01', message: 'relation "t" does not exist' } });
    const one = run();
    const failed = valid(await vacuum.maintenance.run(one.r));
    expect(failed).toMatchObject({ status: 'error', writeOutcome: 'rolled-back' });
    expect(failed.error?.message).toContain('does not exist');
    expect(failed.error?.message).not.toContain(MAINTENANCE_PARTS_TEXT);
    expect(one.phases.at(-1)).toBe('rolled-back');

    const index = harness({ fail: { code: '23505', message: 'could not create unique index' } });
    // A probe that finds nothing to look up keeps the general text.
    const two = run({
      text: 'CREATE UNIQUE INDEX CONCURRENTLY i ON t (v)',
      command: 'CREATE INDEX',
      indexProbe: { table: null, index: null }
    });
    const unknown = valid(await index.maintenance.run(two.r));
    expect(unknown).toMatchObject({
      status: 'unknown',
      writeOutcome: 'unknown',
      error: { code: 'WRITE_OUTCOME_UNKNOWN' }
    });
    expect(unknown.error?.message).toContain('could not create unique index');
    // No probe target: the general text.
    expect(unknown.error?.message).toContain(MAINTENANCE_PARTS_TEXT);
    expect(two.phases.at(-1)).toBe('unknown');

    const probed = harness({ fail: { code: '23505', message: 'could not create unique index' } });
    const three = run({
      text: 'CREATE UNIQUE INDEX CONCURRENTLY dup_v ON s.dup (v)',
      command: 'CREATE INDEX',
      indexProbe: { table: 's.dup', index: 's.dup_v' }
    });
    const named = valid(await probed.maintenance.run(three.r));
    expect(named.error?.message).toBe(
      'could not create unique index INVALID index s.dup_v remains. To remove it, run: DROP INDEX CONCURRENTLY IF EXISTS s.dup_v;'
    );
    // The probe runs on the run's connection before its reset.
    expect(probed.sent.slice(-2)).toEqual([expect.stringContaining('SELECT'), 'DISCARD ALL']);
  });

  it('a receipt that cannot say executing, a failed recheck and a stop before the send send nothing', async () => {
    const notRecorded = harness();
    const one = run({}, { executing: false });
    expect(valid(await notRecorded.maintenance.run(one.r))).toMatchObject({
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_RECORDED' }
    });
    expect(notRecorded.sent).not.toContain('VACUUM t');

    const rechecked = harness();
    const two = run({ beforeCommit: () => 'The connection became read-only.' });
    expect(valid(await rechecked.maintenance.run(two.r))).toMatchObject({
      writeOutcome: 'not-dispatched',
      error: { code: 'WRITE_NOT_COMMITTED', message: 'The connection became read-only.' }
    });
    expect(rechecked.sent).not.toContain('VACUUM t');

    const stopped = harness();
    const controller = new AbortController();
    controller.abort();
    const three = run({ signal: controller.signal });
    expect(valid(await stopped.maintenance.run(three.r))).toMatchObject({
      status: 'cancelled',
      writeOutcome: 'not-dispatched'
    });
    expect(stopped.sent).toEqual([]);
  });

  it('a pooler that moves statements between processes refuses before anything goes out', async () => {
    const h = harness({ pooled: true });
    const { r, phases } = run();
    const result = valid(await h.maintenance.run(r));
    expect(result).toMatchObject({ writeOutcome: 'not-dispatched' });
    expect(result.error?.message).toBe(POOLED_TEXT);
    expect(h.sent).not.toContain('VACUUM t');
    expect(phases).toEqual(['registered', 'not-dispatched']);
  });

  it('a failure with no probe is rolled-back, whatever its text says', async () => {
    const h = harness({ fail: { code: '42P01', message: 'no schema' } });
    const { r, phases } = run({ text: 'REINDEX SCHEMA concurrently_x', command: 'REINDEX' });
    expect(valid(await h.maintenance.run(r))).toMatchObject({ writeOutcome: 'rolled-back' });
    expect(phases.at(-1)).toBe('rolled-back');
  });
});
