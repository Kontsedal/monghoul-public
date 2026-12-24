import { describe, expect, it } from 'bun:test';
import {
  buildSqliteMap,
  NO_TYPE,
  type SqliteMapCatalog,
  sqliteAffinityOf,
  sqliteComparesNatively,
  sqliteLikelyLines,
  sqlitePrimaryKeys
} from '@sidecar/databaseMap/sql/sqliteMap';
import { sqliteUnknownOf } from '@sidecar/databaseMap/sql/sqliteMapProvider';
import { ReadTimeLimitError } from '@sidecar/providers/sql/transfer/sqlTableReader';
import { sqliteCheckSql, sqliteRowSql } from '@sidecar/providers/sqlite/catalog/sqliteMapCatalog';
import {
  SqliteHostEnded,
  SqliteHostFailure
} from '@sidecar/providers/sqlite/host/sqliteHostProcess';

/**
 * The pure parts of the SQLite Database Map: affinities, the nodes and declared lines with names in
 * any case, the finding of a key with no index, the Likely lines, the check and row statements, and
 * why a check gave no counts.
 */

const READ_AT = '2026-10-31T00:00:00.000Z';

const catalog = (over: Partial<SqliteMapCatalog> = {}): SqliteMapCatalog => ({
  tables: [
    {
      name: 'Users',
      kind: 'table',
      strict: false,
      columns: [
        { name: 'ID', type: 'INTEGER', notNull: false, pk: 1 },
        { name: 'email', type: 'TEXT', notNull: true, pk: 0 }
      ]
    },
    {
      name: 'posts',
      kind: 'table',
      strict: true,
      columns: [
        { name: 'id', type: 'INTEGER', notNull: true, pk: 1 },
        { name: 'author', type: 'INTEGER', notNull: false, pk: 0 },
        { name: 'user_id', type: 'INTEGER', notNull: false, pk: 0 },
        { name: 'extra', type: 'ANY', notNull: false, pk: 0 },
        { name: 'loose', type: '', notNull: false, pk: 0 }
      ]
    },
    { name: 'v', kind: 'view', strict: false, columns: [] }
  ],
  foreignKeys: [{ table: 'posts', id: 0, parent: 'users', from: ['AUTHOR'], to: [null] }],
  indexes: [{ table: 'Users', name: 'u_email', unique: true, partial: false, columns: ['email'] }],
  virtualTables: 1,
  unreadViews: [],
  capped: false,
  ...over
});

describe('affinities', () => {
  it("reads a declared type by SQLite's five rules", () => {
    expect(
      [
        'INT',
        'BIGINT',
        'POINT',
        'VARCHAR(40)',
        'CLOB',
        'BLOB',
        '',
        NO_TYPE,
        'DOUBLE',
        'FLOAT',
        'DECIMAL(10,2)',
        'BOOLEAN'
      ].map(sqliteAffinityOf)
    ).toEqual([
      'integer',
      'integer',
      'integer',
      'text',
      'text',
      'blob',
      'blob',
      'blob',
      'real',
      'real',
      'numeric',
      'numeric'
    ]);
  });

  it('compares numbers with numbers, text with text, and none with none; else as text', () => {
    expect(sqliteComparesNatively('INTEGER', 'REAL')).toBe(true);
    expect(sqliteComparesNatively('NUMERIC', 'INT')).toBe(true);
    expect(sqliteComparesNatively('TEXT', 'VARCHAR')).toBe(true);
    expect(sqliteComparesNatively(NO_TYPE, NO_TYPE)).toBe(true);
    expect(sqliteComparesNatively('INTEGER', 'TEXT')).toBe(false);
    expect(sqliteComparesNatively(NO_TYPE, 'INTEGER')).toBe(false);
  });
});

describe('buildSqliteMap', () => {
  it('nodes in main; a key in another case ends at the parent primary key; a gap for virtual tables', () => {
    const parts = buildSqliteMap(catalog(), READ_AT);
    expect(parts.collections.map((node) => [node.name, node.kind, node.relation])).toEqual([
      ['Users', 'table', { schema: 'main', name: 'Users' }],
      ['posts', 'table', { schema: 'main', name: 'posts' }],
      ['v', 'view', { schema: 'main', name: 'v' }]
    ]);
    // A STRICT ANY and no type have no affinity.
    const posts = parts.collections[1]?.fields ?? [];
    expect(posts.find((f) => f.path === 'extra')?.type).toBe(NO_TYPE);
    expect(posts.find((f) => f.path === 'loose')?.type).toBe(NO_TYPE);
    expect(parts.relationships).toEqual([
      expect.objectContaining({
        id: 'catalog:posts:author → Users',
        source: { collection: 'posts', path: 'author', columns: ['author'] },
        target: { collection: 'Users', path: 'ID', columns: ['ID'] },
        tier: 'verified'
      })
    ]);
    expect(parts.findings).toEqual([
      expect.objectContaining({
        kind: 'foreign-key-no-index',
        collection: 'posts',
        sql: 'CREATE INDEX main."idx_posts_author" ON "posts" ("author");'
      })
    ]);
    expect(parts.gaps).toEqual([{ kind: 'fields', message: '1 virtual table is not on the map.' }]);
  });

  it('a key to a view or to a column the parent lacks is a gap, not a line', () => {
    const parts = buildSqliteMap(
      catalog({
        foreignKeys: [
          { table: 'posts', id: 0, parent: 'users', from: ['author'], to: ['nope'] },
          { table: 'posts', id: 1, parent: 'v', from: ['user_id'], to: ['id'] }
        ],
        virtualTables: 0
      }),
      READ_AT
    );
    expect(parts.relationships).toEqual([]);
    expect(parts.gaps.map((gap) => gap.collection)).toEqual(['posts', 'posts']);
  });

  it("the finding's index name is one the file does not have", () => {
    const parts = buildSqliteMap(
      catalog({
        indexes: [
          { table: 'Users', name: 'u_email', unique: true, partial: false, columns: ['email'] },
          {
            table: 'posts',
            name: 'idx_posts_author',
            unique: false,
            partial: true,
            columns: ['author']
          }
        ],
        virtualTables: 0
      }),
      READ_AT
    );
    expect(parts.findings[0]).toMatchObject({
      sql: 'CREATE INDEX main."idx_posts_author_2" ON "posts" ("author");'
    });
  });

  it('a key to a table the file does not have is a gap; an index on the key ends the finding', () => {
    const parts = buildSqliteMap(
      catalog({
        foreignKeys: [
          { table: 'posts', id: 0, parent: 'users', from: ['author'], to: ['ID'] },
          { table: 'posts', id: 1, parent: 'gone', from: ['user_id'], to: ['id'] }
        ],
        indexes: [
          { table: 'posts', name: 'p_author', unique: false, partial: false, columns: ['author'] }
        ],
        virtualTables: 0
      }),
      READ_AT
    );
    expect(parts.relationships).toHaveLength(1);
    expect(parts.findings).toEqual([]);
    expect(parts.gaps).toEqual([expect.objectContaining({ collection: 'posts', kind: 'error' })]);
  });
});

describe('Likely lines and keys', () => {
  it('user_id names Users by its primary key; a declared key and a view make no line', () => {
    const lines = sqliteLikelyLines(catalog(), READ_AT);
    expect(lines.map((line) => line.id)).toEqual(['likely:posts:user_id:Users:ID']);
    expect(lines[0]).toMatchObject({
      origin: 'scan',
      evidence: { targetUnique: true, valuesUnknown: 'not-checked' }
    });
    expect(sqlitePrimaryKeys(catalog())).toEqual({ Users: 'ID', posts: 'id' });
  });
});

describe('the host statements', () => {
  const relation = (name: string) => ({ schema: 'main', name });

  it('a check reads at most the limits, natively or as text', () => {
    const line = {
      source: relation('a"b'),
      column: 'c',
      target: relation('t'),
      targetColumn: 'id',
      sameFamily: true
    };
    const native = sqliteCheckSql(line, { rows: 100.7, values: 30 });
    expect(native).toContain('FROM main."a""b" AS s LIMIT 100)');
    expect(native).toContain('LIMIT 30)');
    expect(native).toContain('t."id" = d.v');
    expect(sqliteCheckSql({ ...line, sameFamily: false }, { rows: 1, values: 1 })).toContain(
      'CAST(t."id" AS TEXT) = CAST(d.v AS TEXT)'
    );
  });

  it('a row read binds each value; a column with no affinity also matches a number by its text', () => {
    expect(sqliteRowSql(relation('t'), ['a', 'b'], ['INTEGER', ''])).toBe(
      `SELECT * FROM main."t" WHERE "a" = ?1 AND ("b" = ?2 OR (typeof("b") IN ('integer', 'real') AND CAST("b" AS TEXT) = ?2)) LIMIT 1`
    );
  });
});

describe('sqliteUnknownOf', () => {
  it('the time limit and a lock are timeouts; a refused file is unauthorized; the rest an error', () => {
    expect(sqliteUnknownOf(new ReadTimeLimitError())).toBe('timeout');
    expect(sqliteUnknownOf(new SqliteHostFailure('SQLITE_BUSY', 'busy'))).toBe('timeout');
    expect(sqliteUnknownOf(new SqliteHostFailure('SQLITE_BUSY_SNAPSHOT', 'busy'))).toBe('timeout');
    expect(sqliteUnknownOf(new SqliteHostFailure('SQLITE_CANTOPEN_ISDIR', 'no'))).toBe(
      'unauthorized'
    );
    expect(sqliteUnknownOf(new SqliteHostFailure('SQLITE_ERROR', 'no such table'))).toBe('error');
    expect(sqliteUnknownOf(new SqliteHostEnded(false))).toBe('error');
    expect(sqliteUnknownOf(new Error('x'))).toBe('error');
  });
});
