import { describe, expect, it } from 'bun:test';
import type { PostgresqlTarget } from '@sidecar/providers/postgresql/client/postgresqlContexts';
import {
  deniedSignalText,
  OWN_SESSION_TEXT,
  postgresqlMonitoringFeature,
  READ_ONLY_SIGNAL_TEXT
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitoring';
import {
  CANCEL_SESSION_SQL,
  CLEAR_ACTIVITY_SNAPSHOT_SQL,
  SIGNAL_TARGET_SQL,
  signalSession,
  TERMINATE_SESSION_SQL
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSignal';
import {
  everyMonitorSql,
  MONITOR_SESSION_LIMITS_SQL,
  MONITOR_STATEMENT_MARK,
  SECTION_ROLLBACK_SQL,
  SECTION_SAVEPOINT_SQL
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';
import { rejection } from '@tests/helpers/rejection';

/**
 * Cancel and Terminate of a PostgreSQL session: the one-statement match by pid and start, the
 * monitor's own sessions, the write protection, the read-only refusal before any statement, and the
 * role's right. The live cases are in
 * `tests/integration/providers/postgresql/postgresqlMonitor.integration.test.ts`.
 */

const INPUT: { pid: number; backendStart: string; action: 'cancel' | 'terminate' } = {
  pid: 4242,
  backendStart: '2026-10-28T08:00:00.123Z',
  action: 'cancel'
};
const MARKER = 'Monghoul Monitor t0k';

function client(rows: Map<string, Record<string, unknown>[]>, fail?: string) {
  const calls: { sql: string; values?: unknown[] }[] = [];
  return {
    calls,
    query: async (marked: string, values?: unknown[]) => {
      // The feature's client marks each statement; the cases name the bare SQL.
      const sql = marked.replace(` ${MONITOR_STATEMENT_MARK}`, '');
      calls.push(values ? { sql, values } : { sql });
      if (fail && (sql === CANCEL_SESSION_SQL || sql === TERMINATE_SESSION_SQL)) {
        throw Object.assign(new Error('permission denied'), { code: fail });
      }
      return { rows: rows.get(sql) ?? [] };
    }
  };
}

const target = (row: Record<string, unknown> | null) =>
  new Map<string, Record<string, unknown>[]>([
    [SIGNAL_TARGET_SQL, row ? [row] : []],
    [CANCEL_SESSION_SQL, [{ signalled: true }]],
    [TERMINATE_SESSION_SQL, [{ signalled: true }]]
  ]);

describe('the signal statements', () => {
  it('match the pid and its start in one statement, never the monitor or the reader', () => {
    for (const sql of [CANCEL_SESSION_SQL, TERMINATE_SESSION_SQL]) {
      expect(sql).toContain('a.pid = $1::integer');
      expect(sql).toContain(
        "pg_catalog.date_trunc('milliseconds', a.backend_start) = $2::timestamptz"
      );
      expect(sql).toContain("a.backend_type = 'client backend'");
      expect(sql).toContain('a.application_name IS DISTINCT FROM $3::text');
      expect(sql).toContain('a.pid <> pg_catalog.pg_backend_pid()');
    }
    expect(CANCEL_SESSION_SQL).toContain('pg_catalog.pg_cancel_backend(a.pid)');
    expect(TERMINATE_SESSION_SQL).toContain('pg_catalog.pg_terminate_backend(a.pid)');
    // The sample's statements still signal nothing.
    expect(everyMonitorSql()).not.toContain(CANCEL_SESSION_SQL);
    expect(everyMonitorSql()).not.toContain(TERMINATE_SESSION_SQL);
  });
});

describe('signalSession', () => {
  it('a running session: the target read, a savepoint, a fresh snapshot, the signal; requested', async () => {
    const c = client(target({ database: 'shop', hidden: false, matches: true, own: false }));
    expect(await signalSession(c, INPUT, MARKER, false, false)).toEqual({ kind: 'requested' });
    expect(c.calls).toEqual([
      { sql: SIGNAL_TARGET_SQL, values: [4242, INPUT.backendStart, MARKER] },
      { sql: SECTION_SAVEPOINT_SQL },
      // The guarded signal reads the activity again, not the transaction's first read.
      { sql: CLEAR_ACTIVITY_SNAPSHOT_SQL },
      { sql: CANCEL_SESSION_SQL, values: [4242, INPUT.backendStart, MARKER] }
    ]);
    const t = client(target({ database: 'shop', hidden: 'f', matches: 't', own: 'f' }));
    await signalSession(t, { ...INPUT, action: 'terminate' }, MARKER, false, false);
    expect(t.calls.at(-1)?.sql).toBe(TERMINATE_SESSION_SQL);
  });

  it('a pid that is no session, or one that ended before the signal: ended', async () => {
    expect(await signalSession(client(target(null)), INPUT, MARKER, false, false)).toEqual({
      kind: 'ended'
    });
    const gone = target({ database: 'shop', hidden: false, matches: true, own: false });
    gone.set(CANCEL_SESSION_SQL, []);
    expect(await signalSession(client(gone), INPUT, MARKER, false, false)).toEqual({
      kind: 'ended'
    });
  });

  it('another start of the pid is a session that ended; a hidden backend is denied', async () => {
    const other = client(target({ database: 'shop', hidden: false, matches: false, own: false }));
    expect(await signalSession(other, INPUT, MARKER, false, false)).toEqual({ kind: 'ended' });
    expect(other.calls.map(({ sql }) => sql)).toEqual([SIGNAL_TARGET_SQL]);
    const hidden = client(target({ database: null, hidden: true, matches: null, own: false }));
    expect(await signalSession(hidden, INPUT, MARKER, false, false)).toEqual({ kind: 'denied' });
    expect(hidden.calls.map(({ sql }) => sql)).toEqual([SIGNAL_TARGET_SQL]);
  });

  it("the monitor's own session is never signalled", async () => {
    const c = client(target({ database: 'shop', hidden: false, matches: true, own: 't' }));
    expect(await signalSession(c, INPUT, MARKER, false, false)).toEqual({ kind: 'own' });
    expect(c.calls.map(({ sql }) => sql)).toEqual([SIGNAL_TARGET_SQL]);
  });

  it("write protection: refused on the session's own database unless confirmed", async () => {
    const c = client(target({ database: 'billing', hidden: false, matches: true, own: false }));
    expect(await signalSession(c, INPUT, MARKER, true, false)).toEqual({
      kind: 'protected',
      database: 'billing'
    });
    expect(c.calls.map(({ sql }) => sql)).toEqual([SIGNAL_TARGET_SQL]);
    expect(
      await signalSession(
        client(target({ database: 'billing', hidden: false, matches: true, own: false })),
        INPUT,
        MARKER,
        true,
        true
      )
    ).toEqual({ kind: 'requested' });
  });

  it('a role that may not signal the session: denied, after a rollback to the savepoint', async () => {
    const c = client(
      target({ database: 'shop', hidden: false, matches: true, own: false }),
      '42501'
    );
    expect(await signalSession(c, INPUT, MARKER, false, false)).toEqual({ kind: 'denied' });
    expect(c.calls.at(-1)).toEqual({ sql: SECTION_ROLLBACK_SQL });
    const other = client(
      target({ database: 'shop', hidden: false, matches: true, own: false }),
      '57P01'
    );
    expect(
      (await rejection<{ code: string }>(signalSession(other, INPUT, MARKER, false, false))).code
    ).toBe('57P01');
  });
});

describe('the signal feature', () => {
  function feature(options: {
    accessMode: 'read-only' | 'read-write';
    writeProtection?: boolean;
    row?: Record<string, unknown> | null;
    fail?: string;
  }) {
    const opened: string[] = [];
    const c = client(
      target(
        options.row === undefined
          ? { database: 'shop', hidden: false, matches: true, own: false }
          : options.row
      ),
      options.fail
    );
    const t = {
      connectionId: 'pg-1',
      revision: 1,
      config: { host: 'h', port: 5432, database: 'shop', accessMode: options.accessMode }
    } as unknown as PostgresqlTarget;
    const f = postgresqlMonitoringFeature({
      contexts: {
        withMetadataClient: (async (
          _t: unknown,
          database: string,
          _s: unknown,
          read: (client: never) => Promise<unknown>
        ) => {
          opened.push(database);
          return read(c as never);
        }) as never,
        onGenerationClose: () => {}
      },
      targetOf: async () => t,
      runProfileOf: async () => ({
        name: 'Analytics',
        target: t,
        writeProtection: options.writeProtection ?? false
      })
    });
    return { f, opened, calls: c.calls };
  }
  const signal = () => new AbortController().signal;

  it('a read-only profile refuses before any statement', async () => {
    const { f, opened } = feature({ accessMode: 'read-only' });
    const error = await rejection<Error & { code: string }>(
      f.cancelOperation('pg-1', INPUT, signal())
    );
    expect([error.code, error.message]).toEqual(['FORBIDDEN', READ_ONLY_SIGNAL_TEXT]);
    expect(opened).toEqual([]);
  });

  it('requested and ended are answers; the refusals are FORBIDDEN in plain words', async () => {
    const ok = feature({ accessMode: 'read-write' });
    expect(await ok.f.cancelOperation('pg-1', INPUT, signal())).toEqual({ outcome: 'requested' });
    expect(ok.calls[0]?.sql).toBe(MONITOR_SESSION_LIMITS_SQL);
    const gone = feature({ accessMode: 'read-write', row: null });
    expect(await gone.f.cancelOperation('pg-1', INPUT, signal())).toEqual({ outcome: 'ended' });

    const refused = async (options: Parameters<typeof feature>[0], input = INPUT) =>
      rejection<Error & { code: string }>(
        feature(options).f.cancelOperation('pg-1', input, signal())
      );
    expect((await refused({ accessMode: 'read-write', fail: '42501' })).message).toBe(
      deniedSignalText(4242)
    );
    expect(
      (
        await refused({
          accessMode: 'read-write',
          row: { database: 'shop', hidden: false, matches: true, own: true }
        })
      ).message
    ).toBe(OWN_SESSION_TEXT);
    const protectedError = await refused(
      {
        accessMode: 'read-write',
        writeProtection: true,
        row: { database: 'billing', hidden: false, matches: true, own: false }
      },
      { ...INPUT, action: 'terminate' }
    );
    expect([protectedError.code, protectedError.message]).toEqual([
      'FORBIDDEN',
      'Write protection blocked: terminate session on "billing". Connection "Analytics" is write-protected.'
    ]);
    const confirmed = feature({ accessMode: 'read-write', writeProtection: true });
    expect(
      await confirmed.f.cancelOperation('pg-1', { ...INPUT, bypassWriteProtection: true }, signal())
    ).toEqual({ outcome: 'requested' });
  });
});
