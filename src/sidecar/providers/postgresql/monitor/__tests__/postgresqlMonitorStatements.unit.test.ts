import { describe, expect, it } from 'bun:test';
import {
  MONITOR_STATEMENT_MARK,
  markStatement
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorSql';
import {
  entryKeyOf,
  STATEMENT_QUERY_CHARS,
  STATEMENT_TEXTS_KEPT,
  STATEMENTS_LIMIT,
  StatementTexts,
  statementColumns,
  statementCountersSql,
  statementOf,
  statementTextsSql
} from '@sidecar/providers/postgresql/monitor/postgresqlMonitorStatements';

/**
 * The Statements list's SQL: the column names by the extension's version, the entry's four-part
 * name, the counters with no text, the texts of new entries only, the order, the limit and the
 * monitor's marked entries.
 */

describe('the column names by the extension version', () => {
  it('1.10 (PostgreSQL 15 and 16) reads blk_read_time, the *_exec_time columns and toplevel', () => {
    expect(statementColumns('1.10')).toEqual({
      totalTime: 'total_exec_time',
      meanTime: 'mean_exec_time',
      minTime: 'min_exec_time',
      maxTime: 'max_exec_time',
      blockReadTime: 'blk_read_time',
      blockWriteTime: 'blk_write_time',
      toplevel: 's.toplevel'
    });
  });

  it('1.11 (PostgreSQL 17) and 1.12 (18) read the shared_blk_* times', () => {
    for (const version of ['1.11', '1.12', '2.0']) {
      expect(statementColumns(version)).toMatchObject({
        totalTime: 'total_exec_time',
        blockReadTime: 'shared_blk_read_time',
        blockWriteTime: 'shared_blk_write_time'
      });
    }
  });

  it('an extension older than 1.9 has no toplevel: each entry is top-level; before 1.8, total_time', () => {
    expect(statementColumns('1.8')).toMatchObject({
      toplevel: 'true',
      totalTime: 'total_exec_time'
    });
    expect(statementColumns('1.7')).toMatchObject({
      totalTime: 'total_time',
      meanTime: 'mean_time',
      blockReadTime: 'blk_read_time',
      toplevel: 'true'
    });
  });
});

describe('the counters and the texts', () => {
  it('the counters read the function with no text, in the quoted schema, and name the entry', () => {
    const sql = statementCountersSql('stats "x"', '1.12', 'totalTime');
    expect(sql).toContain('FROM "stats ""x""".pg_stat_statements(false::boolean) s');
    expect(sql).toContain('s.dbid::text AS dbid, s.userid::text AS userid');
    expect(sql).toContain('s.toplevel AS toplevel');
    expect(sql).not.toContain('s.query,');
    expect(sql).not.toContain('left(');
    expect(sql).toContain('s.shared_blk_read_time AS block_read_ms');
    // The marked entries by their four-part key, not by query ID.
    expect(sql).toContain(
      "(s.queryid::text || ':' || s.dbid::text || ':' || s.userid::text || ':' || (s.toplevel)::text)"
    );
    expect(sql).toContain('= ANY ($1::text[])');
  });

  it('the texts read the entries by query ID, cut to 2000 characters', () => {
    const sql = statementTextsSql('public', '1.7');
    expect(sql).toContain('FROM "public".pg_stat_statements(true::boolean) s');
    expect(sql).toContain('WHERE s.queryid = ANY ($1::bigint[])');
    expect(sql).toContain(`pg_catalog.left(s.query, ${STATEMENT_QUERY_CHARS})`);
    expect(sql).toContain('true AS toplevel');
    expect(STATEMENT_QUERY_CHARS).toBe(2000);
  });

  it('takes one more row than the limit, in the asked order', () => {
    expect(STATEMENTS_LIMIT).toBe(200);
    const orders = {
      totalTime: 's.total_exec_time',
      meanTime: 's.mean_exec_time',
      calls: 's.calls',
      rows: 's.rows',
      blocksRead: 's.shared_blks_read'
    } as const;
    for (const [sort, column] of Object.entries(orders)) {
      const sql = statementCountersSql('public', '1.10', sort as keyof typeof orders);
      expect(sql).toContain(`ORDER BY ${column} DESC NULLS LAST, s.queryid`);
      expect(sql.endsWith('LIMIT 201')).toBe(true);
    }
    // A ClickHouse order reads by total time.
    expect(statementCountersSql('public', '1.10', 'memory')).toContain(
      'ORDER BY s.total_exec_time'
    );
  });

  it('every statement is one SELECT that never creates or resets', () => {
    for (const sql of [
      statementCountersSql('public', '1.10', 'calls'),
      statementTextsSql('public', '1.10')
    ]) {
      expect(/^SELECT\s/.test(sql)).toBe(true);
      expect(sql).not.toMatch(/pg_stat_statements_reset|CREATE|INSERT|UPDATE|DELETE/i);
    }
  });
});

describe('the entry key and the kept texts', () => {
  const row = (patch: Record<string, unknown> = {}) => ({
    query_id: '-4120',
    dbid: '16384',
    userid: '10',
    toplevel: 't',
    ...patch
  });

  it('the same query ID at the top level and inside a function are two entries', () => {
    expect(entryKeyOf(row())).toBe('-4120:16384:10:true');
    expect(entryKeyOf(row({ toplevel: 'f' }))).toBe('-4120:16384:10:false');
    expect(entryKeyOf(row({ dbid: '5' }))).not.toBe(entryKeyOf(row()));
  });

  it('asks for the texts of new entries only, and keeps the marked keys', () => {
    const texts = new StatementTexts();
    expect(texts.missing([row(), row({ toplevel: 'f' }), row({ query_id: null })])).toEqual([
      '-4120'
    ]);
    texts.keep([
      { ...row(), query_text: 'SELECT $1' },
      { ...row({ query_id: '77' }), query_text: `SELECT ${MONITOR_STATEMENT_MARK} 1` }
    ]);
    expect(texts.get(entryKeyOf(row()))).toBe('SELECT $1');
    expect(texts.missing([row()])).toEqual([]);
    expect(texts.missing([row({ toplevel: 'f' })])).toEqual(['-4120']);
    expect([...texts.marked]).toEqual(['77:16384:10:true']);
  });

  it('keeps at most 5000 texts, the oldest out first', () => {
    const texts = new StatementTexts();
    texts.keep(
      Array.from({ length: STATEMENT_TEXTS_KEPT + 1 }, (_, i) => ({
        ...row({ query_id: String(i) }),
        query_text: `SELECT ${i}`
      }))
    );
    expect(texts.get(entryKeyOf(row({ query_id: '0' })))).toBeUndefined();
    expect(texts.get(entryKeyOf(row({ query_id: String(STATEMENT_TEXTS_KEPT) })))).toBe(
      `SELECT ${STATEMENT_TEXTS_KEPT}`
    );
  });
});

describe("the monitor's mark", () => {
  it('goes after the first word, where pg_stat_statements keeps it', () => {
    expect(markStatement('SELECT 1')).toBe(`SELECT ${MONITOR_STATEMENT_MARK} 1`);
    expect(markStatement('WITH s AS (SELECT 1)\nSELECT * FROM s')).toBe(
      `WITH ${MONITOR_STATEMENT_MARK} s AS (SELECT 1)\nSELECT * FROM s`
    );
    expect(markStatement('BEGIN ISOLATION LEVEL READ COMMITTED READ ONLY')).toBe(
      `BEGIN ${MONITOR_STATEMENT_MARK} ISOLATION LEVEL READ COMMITTED READ ONLY`
    );
  });
});

describe('a row as the wire statement', () => {
  it('turns the server text into numbers, with the kept text', () => {
    expect(
      statementOf(
        {
          query_id: '-4120',
          dbid: '16384',
          userid: '10',
          toplevel: 'f',
          database: 'shop',
          user_name: 'app',
          calls: '12',
          total_ms: '30.5',
          mean_ms: '2.54',
          min_ms: '0.1',
          max_ms: '9',
          rows: '120',
          shared_blks_hit: '400',
          shared_blks_read: '7',
          temp_blks_written: '0',
          block_read_ms: '0',
          block_write_ms: null
        },
        'SELECT * FROM orders WHERE id = $1'
      )
    ).toEqual({
      queryId: '-4120',
      databaseId: '16384',
      userId: '10',
      toplevel: false,
      database: 'shop',
      user: 'app',
      calls: 12,
      totalTimeMs: 30.5,
      meanTimeMs: 2.54,
      minTimeMs: 0.1,
      maxTimeMs: 9,
      rows: 120,
      sharedBlocksHit: 400,
      sharedBlocksRead: 7,
      tempBlocksWritten: 0,
      blockReadTimeMs: 0,
      blockWriteTimeMs: 0,
      query: 'SELECT * FROM orders WHERE id = $1'
    });
  });

  it('a statement of another role has no id and no text', () => {
    const statement = statementOf({ query_id: null, calls: '3' }, 'leaked?');
    expect([statement.queryId, statement.query, statement.calls]).toEqual([null, null, 3]);
  });
});
