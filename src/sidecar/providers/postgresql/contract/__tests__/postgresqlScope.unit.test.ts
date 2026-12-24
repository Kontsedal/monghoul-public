import { describe, expect, it } from 'bun:test';
import {
  postgresqlNamedTargets,
  postgresqlServerWideRead,
  treeCallsDblink
} from '@sidecar/providers/postgresql/contract/postgresqlScope';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';

/**
 * What a PostgreSQL statement reaches past its database, for MCP's database allowlist: a dblink
 * call, in each of its forms; a statement of its own tables none.
 */

describe('a PostgreSQL statement past its database', () => {
  it('names a dblink call in each form, and nothing for a plain read', () => {
    for (const text of [
      "SELECT * FROM dblink('dbname=other', 'SELECT 1') AS t(a int)",
      "SELECT dblink_exec('conn', 'DELETE FROM x')",
      'SELECT DBLINK_CONNECT (1)'
    ]) {
      expect(postgresqlNamedTargets(text)).toEqual({ databases: [], tableFunctions: ['dblink'] });
    }
    expect(
      postgresqlNamedTargets('SELECT * FROM sales.orders o JOIN sales.customers c ON true')
    ).toEqual({
      databases: [],
      tableFunctions: []
    });
  });

  it('names a quoted, a commented and a qualified call; no call in a string or a comment', () => {
    for (const text of [
      `SELECT * FROM "dblink"('dbname=other', 'SELECT 1') AS t(a int)`,
      `SELECT * FROM dblink/**/('dbname=other', 'SELECT 1') AS t(a int)`,
      `SELECT "dblink_exec"('dbname=other', 'DELETE FROM t')`,
      `SELECT public.dblink_get_result('c')`,
      `SELECT "public"."dblink"('x', 'y')`,
      `SELECT dblink -- a comment\n ('x', 'y')`
    ]) {
      expect(postgresqlNamedTargets(text).tableFunctions).toEqual(['dblink']);
    }
    for (const text of [
      `SELECT 'dblink(' AS harmless`,
      `SELECT E'it\\'s dblink(' AS harmless`,
      `SELECT $$ dblink('x') $$ AS harmless`,
      `SELECT $body$ dblink('x') $body$`,
      `SELECT 1 /* dblink('x') /* nested */ dblink('y') */`,
      `SELECT dblink_col FROM t`,
      // A quoted name keeps its case: "DBLINK" is not the extension's function.
      `SELECT "DBLINK"(1)`
    ]) {
      expect(postgresqlNamedTargets(text).tableFunctions).toEqual([]);
    }
  });
});

describe('the parse tree is the rule', () => {
  const treeOf = async (text: string) => {
    const outcome = await parsePostgresStatements(text);
    if (!outcome.ok) throw new Error(`parse error: ${outcome.message}`);
    return outcome.statements[0]!.stmt;
  };

  it('names a call in a Unicode-escape name and after any dollar tag', async () => {
    for (const text of [
      String.raw`SELECT * FROM U&"d\0062link"('dbname=other', 'SELECT 1') AS t(a int)`,
      `SELECT * FROM U&"d!0062link" UESCAPE '!' ('dbname=other', 'SELECT 1') AS t(a int)`,
      "SELECT $q1$'$q1$ AS a, dblink('dbname=other', 'SELECT 1') AS b --'",
      "SELECT $é$'$é$ AS a, dblink('dbname=other', 'SELECT 1') AS b --'",
      'SELECT public.dblink_exec(1)'
    ]) {
      const tree = await treeOf(text);
      expect({ text, tree: treeCallsDblink(tree) }).toEqual({ text, tree: true });
      expect(postgresqlNamedTargets(text, tree).tableFunctions).toEqual(['dblink']);
    }
  });

  it('the token scan reads a dollar tag with a digit or a non-ASCII letter as a string', () => {
    for (const text of [
      "SELECT $q1$'$q1$ AS a, dblink('dbname=other', 'SELECT 1') AS b --'",
      "SELECT $é$'$é$ AS a, dblink('dbname=other', 'SELECT 1') AS b --'"
    ]) {
      expect(postgresqlNamedTargets(text).tableFunctions).toEqual(['dblink']);
    }
  });

  it('no call in a string, a comment or a column named dblink', async () => {
    for (const text of [
      "SELECT 'dblink(1)' AS a",
      'SELECT 1 -- dblink(1)',
      'SELECT dblink FROM (SELECT 1 AS dblink) AS t',
      'SELECT $q1$ dblink(1) $q1$'
    ]) {
      const tree = await treeOf(text);
      expect({ text, tree: treeCallsDblink(tree) }).toEqual({ text, tree: false });
      expect(postgresqlNamedTargets(text, tree).tableFunctions).toEqual([]);
    }
  });
});

describe('a read of every session on the server', () => {
  const treeOf = async (text: string) => {
    const outcome = await parsePostgresStatements(text);
    if (!outcome.ok) throw new Error(`parse error: ${outcome.message}`);
    return outcome.statements[0]!.stmt;
  };

  it('names the view and the functions under it, from the tree and from the tokens', async () => {
    const cases: [string, string][] = [
      ['SELECT pid, query FROM pg_stat_activity', 'pg_stat_activity'],
      ['SELECT * FROM pg_catalog.pg_stat_activity a', 'pg_stat_activity'],
      ['SELECT * FROM "pg_stat_activity"', 'pg_stat_activity'],
      ['SELECT count(*) FROM (SELECT 1 FROM PG_STAT_ACTIVITY) s', 'pg_stat_activity'],
      ['SELECT * FROM pg_stat_get_activity(NULL)', 'pg_stat_get_activity'],
      ['SELECT pg_stat_get_backend_activity(1)', 'pg_stat_get_backend_activity'],
      ['WITH s AS (SELECT * FROM pg_stat_activity) SELECT count(*) FROM s', 'pg_stat_activity'],
      // The extension's view and its functions.
      ['SELECT query, calls FROM pg_stat_statements', 'pg_stat_statements'],
      ['SELECT * FROM public.pg_stat_statements(true)', 'pg_stat_statements'],
      ['SELECT * FROM pg_stat_statements_info', 'pg_stat_statements_info'],
      ['SELECT pg_stat_statements_reset()', 'pg_stat_statements_reset']
    ];
    for (const [text, name] of cases) {
      expect({ text, tokens: postgresqlServerWideRead(text) }).toEqual({ text, tokens: name });
      const tree = await treeOf(text);
      expect({ text, tree: postgresqlServerWideRead(text, tree) }).toEqual({ text, tree: name });
    }
  });

  it('reads a Unicode-escape name from the tree, which the token scan cannot', async () => {
    const text = String.raw`SELECT * FROM U&"pg_\0073tat_activity"`;
    expect(postgresqlServerWideRead(text, await treeOf(text))).toBe('pg_stat_activity');
  });

  it('names nothing in a string, a comment, a quoted name of another case or another view', async () => {
    for (const text of [
      "SELECT 'pg_stat_activity' AS a",
      'SELECT 1 -- pg_stat_activity',
      'SELECT $q$ pg_stat_activity $q$',
      'SELECT * FROM "PG_STAT_ACTIVITY"',
      'SELECT * FROM pg_stat_database',
      'SELECT * FROM pg_stat_user_tables'
    ]) {
      expect({ text, tokens: postgresqlServerWideRead(text) }).toEqual({ text, tokens: null });
      const tree = await treeOf(text);
      expect({ text, tree: postgresqlServerWideRead(text, tree) }).toEqual({ text, tree: null });
    }
  });
});
