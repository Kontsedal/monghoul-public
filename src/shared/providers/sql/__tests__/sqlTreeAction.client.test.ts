import type { PostgresqlLocator } from '@shared/providers/postgresql/postgresqlLocator';
import {
  dropLabel,
  postgresqlActionStatement,
  SqlTreeActionRefusal,
  sqlObjectNoun,
  sqlRenameProblem,
  treeActionConfirmText
} from '@shared/providers/sql/sqlTreeAction';
import { describe, expect, it } from 'vitest';

/**
 * The statements and the confirm of a SQL tree row's Drop and Clear All Rows: quoted names, IF
 * EXISTS on a drop, no CASCADE, the pairs the tree offers, no system schema, and MongoDB's
 * questions with SQL nouns.
 */

const relation = (kind: string, schema: string, name: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind,
    database: 'd',
    schema,
    name
  }) as PostgresqlLocator;
const schemaOf = (schema: string) =>
  ({
    version: 1,
    providerId: 'postgresql',
    kind: 'schema',
    database: 'd',
    schema
  }) as PostgresqlLocator;

describe('postgresqlActionStatement', () => {
  it('quotes each name: a quote, a dot, a space, upper case and a semicolon stay one name', () => {
    expect(postgresqlActionStatement('truncate', relation('table', 'My "s"', 'a.b c;'))).toBe(
      'TRUNCATE TABLE "My ""s"""."a.b c;"'
    );
    expect(postgresqlActionStatement('drop', relation('table', 's', 'T'))).toBe(
      'DROP TABLE IF EXISTS "s"."T"'
    );
    expect(postgresqlActionStatement('drop', relation('view', 's', 'v'))).toBe(
      'DROP VIEW IF EXISTS "s"."v"'
    );
    expect(postgresqlActionStatement('drop', relation('materialized-view', 's', 'm'))).toBe(
      'DROP MATERIALIZED VIEW IF EXISTS "s"."m"'
    );
    expect(postgresqlActionStatement('drop', schemaOf('Sales'))).toBe(
      'DROP SCHEMA IF EXISTS "Sales"'
    );
  });

  it('refuses a pair the tree does not offer, and a system schema', () => {
    const refusal = (run: () => unknown) => expect(run).toThrow(SqlTreeActionRefusal);
    refusal(() => postgresqlActionStatement('truncate', relation('view', 's', 'v')));
    refusal(() => postgresqlActionStatement('truncate', schemaOf('s')));
    refusal(() => postgresqlActionStatement('drop', relation('foreign-table', 's', 'f')));
    refusal(() => postgresqlActionStatement('drop', relation('sequence', 's', 'q')));
    refusal(() =>
      postgresqlActionStatement('drop', {
        version: 1,
        providerId: 'postgresql',
        kind: 'database',
        database: 'd'
      })
    );
    for (const system of ['pg_catalog', 'information_schema', 'pg_toast', 'pg_temp_3']) {
      refusal(() => postgresqlActionStatement('drop', schemaOf(system)));
      refusal(() => postgresqlActionStatement('truncate', relation('table', system, 't')));
    }
    // `public` is an ordinary schema.
    expect(postgresqlActionStatement('drop', relation('table', 'public', 't'))).toBe(
      'DROP TABLE IF EXISTS "public"."t"'
    );
  });
});

describe('treeActionConfirmText', () => {
  const at = { database: 'shop', connectionName: 'Prod' };

  it("asks MongoDB's questions with SQL nouns", () => {
    expect(treeActionConfirmText('truncate', { kind: 'table', shownName: 's.t', ...at })).toEqual({
      title: 'Clear Table',
      message:
        'Are you sure you want to clear all rows from the table "s.t" in database "shop" on connection "Prod"? This cannot be undone.',
      confirmLabel: 'Clear All Rows'
    });
    expect(treeActionConfirmText('drop', { kind: 'view', shownName: 's.v', ...at }).title).toBe(
      'Delete View'
    );
    const schema = treeActionConfirmText('drop', { kind: 'schema', shownName: 's', ...at });
    expect(schema.title).toBe('Drop Schema');
    expect(schema.message).toContain('Only an empty schema is dropped');
  });

  it('labels a Drop row by its kind', () => {
    expect(dropLabel('table')).toBe('Drop Table');
    expect(dropLabel('materialized-view')).toBe('Drop Materialized View');
    expect(dropLabel('schema')).toBe('Drop Schema');
  });
});

describe('Rename', () => {
  it('builds ALTER ... RENAME TO with both names quoted and no IF EXISTS', () => {
    expect(
      postgresqlActionStatement('rename', relation('table', 'My "s"', 'a.b c;'), 'N "x".y z;')
    ).toBe('ALTER TABLE "My ""s"""."a.b c;" RENAME TO "N ""x"".y z;"');
    expect(postgresqlActionStatement('rename', relation('view', 's', 'v'), 'w')).toBe(
      'ALTER VIEW "s"."v" RENAME TO "w"'
    );
    expect(postgresqlActionStatement('rename', relation('materialized-view', 's', 'm'), 'M')).toBe(
      'ALTER MATERIALIZED VIEW "s"."m" RENAME TO "M"'
    );
    expect(postgresqlActionStatement('rename', schemaOf('Sales'), 'sales_2')).toBe(
      'ALTER SCHEMA "Sales" RENAME TO "sales_2"'
    );
  });

  it('refuses a bad new name, a kind with no Rename and a system schema, old or new', () => {
    const refusal = (run: () => unknown) => expect(run).toThrow(SqlTreeActionRefusal);
    refusal(() => postgresqlActionStatement('rename', relation('table', 's', 't')));
    refusal(() => postgresqlActionStatement('rename', relation('table', 's', 't'), 't'));
    refusal(() => postgresqlActionStatement('rename', relation('foreign-table', 's', 'f'), 'g'));
    refusal(() => postgresqlActionStatement('rename', relation('sequence', 's', 'q'), 'r'));
    refusal(() => postgresqlActionStatement('rename', schemaOf('pg_catalog'), 'x'));
    refusal(() => postgresqlActionStatement('rename', relation('table', 'pg_toast', 't'), 'u'));
    refusal(() => postgresqlActionStatement('rename', schemaOf('s'), 'information_schema'));
    refusal(() => postgresqlActionStatement('rename', schemaOf('s'), 'pg_mine'));
    // A table may take a pg_ name: only a schema's is the server's.
    expect(postgresqlActionStatement('rename', relation('table', 's', 't'), 'pg_t')).toBe(
      'ALTER TABLE "s"."t" RENAME TO "pg_t"'
    );
  });

  it('sqlRenameProblem: empty, the same, a NUL, an edge space, past 63 bytes', () => {
    expect(sqlRenameProblem('table', 't', '')).toBe('Enter a new name.');
    expect(sqlRenameProblem('table', 't', 't')).toBe('The new name is the current name.');
    expect(sqlRenameProblem('table', 't', 'a\0b')).toBe('A name cannot hold a NUL character.');
    expect(sqlRenameProblem('table', 't', ' u')).toBe('A name cannot start or end with a space.');
    expect(sqlRenameProblem('table', 't', 'u ')).toBe('A name cannot start or end with a space.');
    expect(sqlRenameProblem('table', 't', 'a'.repeat(63))).toBeNull();
    expect(sqlRenameProblem('table', 't', 'a'.repeat(64))).toBe(
      'A name can have at most 63 bytes.'
    );
    // Bytes, not characters: 31 two-byte letters are 62 bytes, 32 are 64.
    expect(sqlRenameProblem('table', 't', 'é'.repeat(31))).toBeNull();
    expect(sqlRenameProblem('table', 't', 'é'.repeat(32))).not.toBeNull();
    expect(sqlRenameProblem('schema', 's', 'pg_x')).toContain('pg_');
    // The server keeps the lower-case prefix only.
    expect(sqlRenameProblem('schema', 's', 'PG_x')).toBeNull();
    expect(sqlRenameProblem('table', 't', 'Ünïcode "name".x')).toBeNull();
  });

  it("asks MongoDB's Rename Anyway, and names the kind", () => {
    expect(
      treeActionConfirmText('rename', {
        kind: 'materialized-view',
        shownName: 's.m',
        database: 'shop',
        connectionName: 'Prod',
        newName: 'm2'
      })
    ).toEqual({
      title: 'Rename Materialized View',
      message:
        'Rename the materialized view "s.m" to "m2" in database "shop" on connection "Prod"?',
      confirmLabel: 'Rename Anyway'
    });
    expect(sqlObjectNoun('schema')).toBe('Schema');
    expect(sqlObjectNoun('sequence')).toBe('Object');
  });
});
