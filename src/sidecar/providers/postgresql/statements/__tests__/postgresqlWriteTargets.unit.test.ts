import { describe, expect, it } from 'bun:test';
import { parsePostgresStatements } from '@sidecar/providers/postgresql/statements/postgresqlParser';
import { postgresqlWriteTargets } from '@sidecar/providers/postgresql/statements/postgresqlWriteTargets';

/**
 * The schemas a write targets, for the confirm's schema row, read from the real parser's tree. Null
 * is a name with no schema; `undefined` is a statement whose targets the module cannot name, so the
 * confirm names no schema.
 */

async function targets(sql: string): Promise<Array<string | null> | undefined> {
  const parsed = await parsePostgresStatements(sql);
  if (!parsed.ok || parsed.statements.length !== 1) throw new Error(`not one statement: ${sql}`);
  return postgresqlWriteTargets(parsed.statements[0]!);
}

describe('postgresqlWriteTargets', () => {
  it("names the schema of a data change's relation, null for a name with no schema", async () => {
    const cases: Array<[string, Array<string | null>]> = [
      ['DELETE FROM other.t', ['other']],
      ['DELETE FROM t', [null]],
      ['UPDATE sales.t SET v = 1 WHERE id = 2', ['sales']],
      ['INSERT INTO a.t SELECT * FROM b.s', ['a']],
      ['MERGE INTO a.t USING b.s ON a.t.id = s.id WHEN MATCHED THEN DELETE', ['a']],
      ['WITH r AS (SELECT 1) DELETE FROM a.t', ['a']],
      // A three-part name names its database too: the schema is the middle part.
      ['DELETE FROM db.a.t', ['a']]
    ];
    for (const [sql, expected] of cases) expect([sql, await targets(sql)]).toEqual([sql, expected]);
  });

  it('names each target of TRUNCATE, DROP and VACUUM in order', async () => {
    const cases: Array<[string, Array<string | null>]> = [
      ['TRUNCATE a.t, u', ['a', null]],
      ['DROP TABLE a.x, b.y CASCADE', ['a', 'b']],
      ['DROP VIEW v', [null]],
      ['DROP FUNCTION a.f(int)', ['a']],
      ['DROP TYPE a.ty', ['a']],
      // DROP SCHEMA targets the schema itself.
      ['DROP SCHEMA s1, s2', ['s1', 's2']],
      ['VACUUM FULL a.t', ['a']],
      // A trigger, a rule or a policy is in its table's schema; the table is no schema. An operator
      // class names its index method first.
      ['DROP TRIGGER audit ON sales.orders', ['sales']],
      ['DROP TRIGGER audit ON orders', [null]],
      ['DROP RULE audit ON db.sales.orders', ['sales']],
      ['DROP POLICY IF EXISTS audit ON sales.orders', ['sales']],
      ['DROP OPERATOR CLASS c USING btree', [null]],
      ['DROP OPERATOR FAMILY s.f USING btree', ['s']]
    ];
    for (const [sql, expected] of cases) expect([sql, await targets(sql)]).toEqual([sql, expected]);
  });

  it('names the object a DDL statement makes or changes', async () => {
    const cases: Array<[string, Array<string | null>]> = [
      ['ALTER TABLE a.t DROP COLUMN v', ['a']],
      ['ALTER TABLE a.t RENAME TO u', ['a']],
      ['CREATE TABLE a.t (x int)', ['a']],
      ['CREATE INDEX ON a.t (x)', ['a']],
      ['CREATE TABLE a.t2 AS SELECT 1', ['a']],
      ['CREATE OR REPLACE VIEW a.v AS SELECT 1', ['a']],
      ['ALTER SEQUENCE a.s RESTART', ['a']],
      ['REFRESH MATERIALIZED VIEW a.m', ['a']],
      ['CREATE OR REPLACE FUNCTION a.f() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$', ['a']],
      ['CREATE DOMAIN d AS int', [null]],
      ["CREATE TYPE a.e AS ENUM ('x')", ['a']],
      ['CREATE TYPE a.c AS (x int)', ['a']],
      ['CREATE SCHEMA s3', ['s3']]
    ];
    for (const [sql, expected] of cases) expect([sql, await targets(sql)]).toEqual([sql, expected]);
  });

  it('names nothing it cannot read, so the confirm shows no wrong schema', async () => {
    for (const sql of [
      // A data-modifying CTE writes a second relation.
      'WITH d AS (DELETE FROM a.t RETURNING *) INSERT INTO b.t SELECT * FROM d',
      'WITH d AS (DELETE FROM a.t RETURNING *) SELECT * FROM d',
      // Code Monghoul cannot read.
      'DO $$ BEGIN DELETE FROM a.t; END $$',
      'CALL a.p()',
      // A temporary relation is in pg_temp, not in the tab's schema.
      'CREATE TEMP TABLE x (y int)',
      // A RENAME with no relation, a CLUSTER of every table, a COMMENT.
      'ALTER FUNCTION a.f() RENAME TO g',
      'CLUSTER',
      "COMMENT ON TABLE a.t IS 'x'"
    ]) {
      expect([sql, await targets(sql)]).toEqual([sql, undefined]);
    }
  });
});
