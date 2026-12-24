import { describe, expect, it } from 'bun:test';
import { SQL_SCRIPT_MAX_STATEMENTS } from '@shared/providers/sql/sqlScript';
import {
  SqlSelectionError,
  StatementNotSupportedError
} from '@sidecar/providers/providerUnavailable';
import type { SqliteClassOf } from '@sidecar/providers/sqlite/run/sqliteRunPlan';
import { planSqliteScript } from '@sidecar/providers/sqlite/run/sqliteScriptPlan';
import { rejection } from '@tests/helpers/rejection';

/** The plan of a script, with no host: a SELECT reads, a BEGIN opens a transaction, the rest writes. */
const classOf: SqliteClassOf = async (sql) =>
  /^\s*SELECT/i.test(sql) ? 'read' : /^\s*BEGIN/i.test(sql) ? 'transaction' : 'write';

const plan = (source: string, [start, end] = [0, 0], of = classOf) =>
  planSqliteScript(
    source,
    { selectionStart: start, selectionEnd: end, cursorOffset: end },
    { writes: true },
    of
  );

describe('planSqliteScript', () => {
  it('plans every statement in order, and says which part of the text it covers', async () => {
    const source = '  SELECT 1;\nINSERT INTO t VALUES (1);\nSELECT 2;  ';
    const script = await plan(source);
    expect(script.steps.map((step) => step.facts.command)).toEqual(['SELECT', 'INSERT', 'SELECT']);
    expect(source.slice(script.sourceStartUtf16, script.sourceEndUtf16)).toStartWith('SELECT 1');
    expect(source.slice(script.sourceStartUtf16, script.sourceEndUtf16)).toContain('SELECT 2');
  });

  it('plans only the selected statements', async () => {
    const source = 'SELECT 1; SELECT 2; DELETE FROM t WHERE a = 1;';
    const script = await plan(source, [0, source.indexOf('DELETE')]);
    expect(script.steps.map((step) => step.facts.command)).toEqual(['SELECT', 'SELECT']);
  });

  it('refuses text with no statement, and text that does not parse', async () => {
    const empty = await rejection(plan('-- a note\n'));
    expect(empty).toBeInstanceOf(SqlSelectionError);
    expect(empty).toMatchObject({ code: 'EMPTY_QUERY' });
    expect(await rejection(plan("SELECT 'open"))).toMatchObject({ code: 'PARSE_ERROR' });
  });

  it('takes the most statements a script may have, and refuses one more', async () => {
    const script = await plan('SELECT 1;'.repeat(SQL_SCRIPT_MAX_STATEMENTS));
    expect(script.steps).toHaveLength(SQL_SCRIPT_MAX_STATEMENTS);
    const long = await rejection(plan('SELECT 1;'.repeat(SQL_SCRIPT_MAX_STATEMENTS + 1)));
    expect(long).toBeInstanceOf(StatementNotSupportedError);
    expect(long).toMatchObject({ reason: 'script-too-long' });
    expect(long.message).toContain(String(SQL_SCRIPT_MAX_STATEMENTS + 1));
  });

  it('names the statement that a single run would refuse', async () => {
    const refused = await rejection(plan('SELECT 1; BEGIN; SELECT 2;'));
    expect(refused).toBeInstanceOf(StatementNotSupportedError);
    expect(refused.message).toStartWith('Statement 2 of the script: ');
  });

  it("passes on SQLite's own error for a statement that does not prepare", async () => {
    const broken = new Error('no such table: gone');
    const failed = await rejection(
      plan('SELECT 1; SELECT * FROM gone;', [0, 0], async (sql) => {
        if (sql.includes('gone')) throw broken;
        return 'read';
      })
    );
    expect(failed).toBe(broken);
  });
});
