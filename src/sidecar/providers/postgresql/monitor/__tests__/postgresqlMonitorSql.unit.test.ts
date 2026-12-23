import { describe, expect, it } from 'bun:test';
import {
  ACTIVITY_SQL,
  everyMonitorSql,
  monitorApplicationName,
  monitorSqlProfile,
  SECTION_ROLLBACK_SQL,
  SECTION_SAVEPOINT_SQL,
  SESSIONS_SQL,
  statementsReadySql
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';

/**
 * The PostgreSQL Cluster Monitor's statements: the version profiles, and a guard that every
 * statement is a plain read. The statements run on the fixture in
 * `tests/integration/providers/postgresql/postgresqlMonitor.integration.test.ts`.
 */

describe('the version profiles', () => {
  const cases: Array<[number, string, boolean, boolean]> = [
    // server_version_num, the checkpoint view, `num_done`, the WAL write columns
    [140_010, 'pg_stat_bgwriter b', false, true],
    [150_019, 'pg_stat_bgwriter b', false, true],
    [160_004, 'pg_stat_bgwriter b', false, true],
    [170_002, 'pg_stat_checkpointer c', false, true],
    [180_006, 'pg_stat_checkpointer c', true, false],
    [190_000, 'pg_stat_checkpointer c', true, false]
  ];
  for (const [versionNum, view, done, writes] of cases) {
    it(`${versionNum}: ${view}, num_done ${done}, WAL writes ${writes}`, () => {
      const profile = monitorSqlProfile(versionNum);
      expect(profile.checkpoint).toContain(`FROM pg_catalog.${view}`);
      expect(profile.checkpoint.includes('c.num_done')).toBe(done);
      expect(profile.checkpoint.includes('checkpoints_timed')).toBe(view.includes('bgwriter'));
      expect(profile.wal.includes('w.wal_write AS writes')).toBe(writes);
      expect(profile.wal).toContain('FROM pg_catalog.pg_stat_wal w');
    });
  }

  it('an unknown newer major takes the newest profile; an older one the oldest', () => {
    expect(monitorSqlProfile(190_000).major).toBe(18);
    expect(monitorSqlProfile(130_000).major).toBe(15);
  });
});

describe('every monitor statement is a read', () => {
  const statements = everyMonitorSql();

  it('each one is a SELECT, a WITH of SELECTs, or the section savepoint and its rollback', () => {
    for (const sql of statements) {
      if (sql === SECTION_SAVEPOINT_SQL || sql === SECTION_ROLLBACK_SQL) continue;
      expect([sql.slice(0, 40), /^(SELECT|WITH)\s/.test(sql)]).toEqual([sql.slice(0, 40), true]);
    }
  });

  it('none creates, changes, resets or signals anything', () => {
    const forbidden = [
      /pg_stat_statements_reset/i,
      /pg_stat_reset/i,
      /\bCREATE\b/i,
      /\bALTER\b/i,
      /\bDROP\b/i,
      /\bINSERT\b/i,
      /\bUPDATE\b/i,
      /\bDELETE\b/i,
      /\bTRUNCATE\b/i,
      /\bGRANT\b/i,
      /\bVACUUM\b/i,
      /\bANALYZE\b/i,
      /pg_terminate_backend/i,
      /pg_cancel_backend/i,
      /pg_reload_conf/i,
      /\bnextval\b/i
    ];
    for (const sql of statements) {
      for (const pattern of forbidden) {
        expect([pattern.source, pattern.test(sql)]).toEqual([pattern.source, false]);
      }
    }
  });

  it('only the session limits call set_config, and only for this transaction', () => {
    const setters = statements.filter((sql) => sql.includes('set_config'));
    expect(setters).toHaveLength(1);
    expect(setters[0]?.match(/set_config\([^)]*\)/g)).toEqual([
      "set_config('lock_timeout', '1000', true)",
      "set_config('idle_in_transaction_session_timeout', '10000', true)",
      // The monitor's reads name themselves with its marker.
      "set_config('application_name', $1::text, true)"
    ]);
    expect(monitorApplicationName('ab12')).toBe('Monghoul Monitor ab12');
  });

  it('the readiness read calls the statistics function with no query text', () => {
    expect(statementsReadySql('public')).toBe(
      'SELECT 1 AS ready FROM "public".pg_stat_statements(false::boolean) LIMIT 1'
    );
    expect(statementsReadySql('my"stats')).toContain('"my""stats".pg_stat_statements(');
  });

  it('a lock wait counts from pg_locks.waitstart, not state_change', () => {
    // The one `state_change` is the idle in transaction age; no lock wait reads it.
    expect(ACTIVITY_SQL.match(/state_change/g)).toHaveLength(1);
    expect(ACTIVITY_SQL).toContain(
      'pg_catalog.max(extract(epoch FROM pg_catalog.now() - a.state_change)) FILTER ('
    );
    expect(ACTIVITY_SQL).toContain('pg_catalog.min(l.waitstart) AS waitstart');
    expect(ACTIVITY_SQL).toContain('WHERE NOT l.granted AND EXISTS (SELECT 1 FROM waiting)');
    expect(ACTIVITY_SQL).toContain('ORDER BY x.waitstart NULLS LAST, x.pid LIMIT 20');
  });

  it('only the Live list reads the query text of a session, cut to 4000', () => {
    for (const sql of statements) {
      if (sql === SESSIONS_SQL) continue;
      expect(/\bquery\b/i.test(sql)).toBe(false);
    }
    expect(ACTIVITY_SQL).toContain('pg_catalog.pg_stat_activity');
    expect(SESSIONS_SQL.match(/\ba\.query\b/g)).toEqual(['a.query']);
    expect(SESSIONS_SQL).toContain('pg_catalog.left(a.query, 4000) AS query_text');
  });

  it('the Live list: its own backend and the monitor out, 501 rows, locks only for a waiter', () => {
    expect(SESSIONS_SQL).toContain('a.pid <> pg_catalog.pg_backend_pid()');
    // The marker of this monitor, not the bare name a user connection can take.
    expect(SESSIONS_SQL).toContain('a.application_name IS DISTINCT FROM $3::text');
    expect(SESSIONS_SQL).not.toContain("'Monghoul Monitor'");
    expect(SESSIONS_SQL).toContain("a.backend_type = 'client backend'");
    expect(SESSIONS_SQL).toContain('LIMIT 501');
    expect(SESSIONS_SQL).toContain(
      "CASE WHEN s.wait_event_type = 'Lock' THEN pg_catalog.pg_blocking_pids(s.pid) END"
    );
    // `pg_blocking_pids` is the only lock read, and only in that branch.
    expect(SESSIONS_SQL.match(/pg_blocking_pids/g)).toHaveLength(1);
    // It runs over the kept rows, after the filter, the order and the limit.
    const limit = SESSIONS_SQL.indexOf('LIMIT 501');
    const blockers = SESSIONS_SQL.indexOf('pg_blocking_pids');
    const filter = SESSIONS_SQL.indexOf('>= $1::float8');
    expect(filter).toBeGreaterThan(0);
    expect(filter).toBeLessThan(limit);
    expect(limit).toBeLessThan(blockers);
    expect(SESSIONS_SQL.slice(blockers)).toContain('FROM s\n');
    expect(SESSIONS_SQL).not.toContain('pg_locks');
    expect(SESSIONS_SQL).toContain('$1::float8');
    expect(SESSIONS_SQL).toContain('$2::boolean');
  });
});
