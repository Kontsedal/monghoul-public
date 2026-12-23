import { describe, expect, it } from 'bun:test';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * The writers of the provider storage. Each provider table has the writers listed here and no
 * other, and no PostgreSQL module writes a table it does not own. The migration stages are out of
 * scope: each one reshapes an existing store one time, before the owners exist. A new writer
 * changes a list on purpose, in the commit that adds it.
 */

const STAGES = 'src/sidecar/platform/storage/stages/';

/**
 * The files outside the stages, each with `rel` and with `text` as its code: comments blanked,
 * strings kept, because raw SQL names a table in a string.
 */
const FILES = readSources('src')
  .filter((file) => !file.name.startsWith(STAGES))
  .map((file) => ({ rel: file.name, text: file.code, file }));

/**
 * A write to one table, in the forms `uiStateWriters.unit.test.ts` checks: a Drizzle `insert`, `update`
 * or `delete` of the table, the table under another name (an assignment, an import alias, a
 * destructure with a new name), raw SQL `INSERT [OR …] INTO`, `REPLACE INTO`, `UPDATE [OR …]` or
 * `DELETE FROM` with a `main.` schema, quoted or not, and the same verbs before the table in a
 * `sql` template. A text check cannot see a write through a helper that takes the table as an
 * argument, or SQL whose table name is a variable: a review of each new writer covers those.
 */
function writePattern(drizzle: string, table: string): RegExp {
  return new RegExp(
    [
      String.raw`\.(?:insert|update|delete)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*?\b${drizzle}\s*\)`,
      String.raw`\b(?:const|let|var)\s+\w+\s*=\s*(?:\w+\.)?${drizzle}\s*[;,)]`,
      String.raw`\b${drizzle}\s+as\s+\w+`,
      String.raw`\{[^}]*\b${drizzle}\s*:\s*\w+[^}]*\}\s*=`,
      String.raw`\b(?:UPDATE(?:\s+OR\s+\w+)?|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|DELETE\s+FROM)\s+(?:["\x60[]?main["\x60\]]?\.)?["\x60[]?${table}\b`,
      String.raw`\b(?:UPDATE|INTO|FROM)\s+\$\{\s*(?:\w+\.)?${drizzle}\s*\}`
    ].join('|'),
    'i'
  );
}

const writersOf = (drizzle: string, table: string) => {
  const pattern = writePattern(drizzle, table);
  return FILES.filter((file) => pattern.test(file.text))
    .map((file) => file.rel)
    .sort();
};

describe('the storage writers added for providers', () => {
  it('the catalog cache and the pins have one writer each; the receipts their repository', () => {
    // The SQL catalog cache, shared by every SQL engine.
    const CACHE = ['src/sidecar/providers/sql/catalog/sqlCatalogCache.ts'];
    expect(writersOf('providerResources', 'provider_resources')).toEqual(CACHE);
    expect(writersOf('providerCatalogScopes', 'provider_catalog_scopes')).toEqual(CACHE);
    // The rows' steps, which the one pin writer (ProviderPinsModel) calls in its transaction.
    expect(writersOf('providerPins', 'provider_pins')).toEqual([
      'src/sidecar/providers/sql/catalog/sqlPinsRepository.ts'
    ]);
    expect(writersOf('providerWriteReceipts', 'provider_write_receipts')).toEqual([
      'src/sidecar/providers/writes/providerWriteReceiptsRepository.ts'
    ]);
  });

  it('the operation logs and their steps have the log owner as their writer', () => {
    // The owner's repository inserts and updates; the group delete removes terminal groups and,
    // through the foreign key, their steps.
    expect(writersOf('operationLogs', 'operation_logs')).toEqual([
      'src/sidecar/operations/activity/activityGroups.ts',
      'src/sidecar/operations/activity/activityRepository.ts'
    ]);
    expect(writersOf('operationLogSteps', 'operation_log_steps')).toEqual([
      'src/sidecar/operations/activity/activityRepository.ts'
    ]);
  });

  it('the SQL row codec alone names the config columns; a favorite request and view have one owner', () => {
    // The Drizzle names of the four columns, and their SQL names, outside the schema files.
    const SCHEMA = [
      'src/sidecar/platform/storage/schema.ts',
      'src/sidecar/platform/storage/schemaSql.ts'
    ];
    const naming = (pattern: RegExp) =>
      FILES.filter((file) => file.rel.startsWith('src/sidecar/') && !SCHEMA.includes(file.rel))
        .filter((file) => pattern.test(file.text))
        .map((file) => file.rel)
        // A directory read has no fixed order on Linux.
        .sort();
    // The SQL row codec is the one reader and writer of the config columns, for every SQL engine.
    expect(
      naming(
        /\bproviderConfigVersion\b|\bprovider_config_version\b|\bproviderConfig\b|\bprovider_config\b/
      )
    ).toEqual([
      // The sweep reads the config version, to leave a later version's row alone.
      'src/sidecar/platform/storage/secretsMigration.ts',
      'src/sidecar/providers/sql/profile/sqlProfilesRepository.ts'
    ]);
    // A favorite's request and view have one owner: the favorites repository and its field codec.
    const FAVORITE_OWNERS = [
      'src/sidecar/sidebar/favoriteProviderFields.ts',
      'src/sidecar/sidebar/favoriteQueriesRepository.ts'
    ];
    expect(naming(/\bproviderViewState\b|\bprovider_view_state\b/)).toEqual(FAVORITE_OWNERS);
    // `provider_request` is also an operation log column: of the writers of `favorite_queries`,
    // only the owners name it.
    const favoriteWriters = writersOf('favoriteQueries', 'favorite_queries');
    expect(favoriteWriters.length).toBeGreaterThan(0);
    for (const rel of favoriteWriters) {
      const text = FILES.find((file) => file.rel === rel)?.text ?? '';
      expect({ rel, names: /\bproviderRequest\b|\bprovider_request\b/.test(text) }).toEqual({
        rel,
        names: FAVORITE_OWNERS.includes(rel)
      });
    }
  });

  it('no PostgreSQL module but the row codec, the catalog cache and the pin rows reaches the store', () => {
    // The row codec owns the `connections` rows of PostgreSQL profiles; the
    // catalog cache owns `provider_resources` and `provider_catalog_scopes`.
    const OWNERS = [
      'src/sidecar/providers/postgresql/contract/postgresqlProfilesRepository.ts',
      'src/sidecar/providers/postgresql/contract/postgresqlCatalogCache.ts',
      'src/sidecar/providers/postgresql/contract/postgresqlPinsRepository.ts'
    ];
    const postgresql = FILES.filter(
      (file) =>
        !OWNERS.includes(file.rel) &&
        (/^src\/sidecar\/providers\/postgresql/.test(file.rel) ||
          file.rel.startsWith('src/shared/providers/postgresql/'))
    );
    expect(postgresql.length).toBeGreaterThan(5);
    const STORE = /platform\/storage|drizzle-orm|bun:sqlite/;
    const SQL_WRITE =
      /\b(?:INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE\s+\S+\s+SET|DELETE\s+FROM)\b/i;
    /** An import of the store, of any kind, or a write in SQL text. */
    const reachesStore = (file: SourceFile, serverSql: boolean) =>
      file.imports.some((each) => STORE.test(each.specifier)) ||
      (!serverSql && SQL_WRITE.test(file.code));
    const planted = (text: string) => reachesStore(sampleSource('src/sidecar/x.ts', text), false);
    expect(planted("import type { Db } from '../../platform/storage/database';")).toBe(true);
    expect(planted("const db = await import('bun:sqlite');")).toBe(true);
    expect(planted("run('DELETE FROM pins WHERE id = 1');")).toBe(true);
    expect(planted('// DELETE FROM pins, and bun:sqlite\nexport {};')).toBe(false);
    // The grid edit builder and the import's statements write SQL for the user's PostgreSQL server,
    // never for the store; they may not import the store.
    const SERVER_SQL = [
      'src/sidecar/providers/postgresql/writes/postgresqlEditStatements.ts',
      'src/sidecar/providers/postgresql/transfer/postgresqlImportStatements.ts'
    ];
    expect(
      postgresql
        .filter((each) => reachesStore(each.file, SERVER_SQL.includes(each.rel)))
        .map((f) => f.rel)
    ).toEqual([]);
  });

  it('the write pattern finds each form of write and skips a read', () => {
    const pattern = writePattern('providerPins', 'provider_pins');
    for (const write of [
      'db.insert(schema.providerPins)',
      'tx.update( schema.providerPins )',
      'db.delete(providerPins)',
      'const table = schema.providerPins;',
      "import { providerPins as pins } from '../platform/storage/schema';",
      "sqlite.exec('INSERT OR REPLACE INTO provider_pins (id) VALUES (1)')",
      "sqlite.exec('DELETE FROM [provider_pins]')",
      "sqlite.exec('UPDATE main.provider_pins SET x = 1')",
      'sqlite.exec(\'DELETE FROM "main"."provider_pins"\')',
      'const { providerPins: pins } = schema;',
      'db.run(sql`DELETE FROM ${schema.providerPins}`)'
    ]) {
      expect({ write, found: pattern.test(write) }).toEqual({ write, found: true });
    }
    for (const read of [
      'db.select().from(schema.providerPins)',
      "sqlite.query('SELECT * FROM provider_pins')",
      'db.insert(schema.providerPinsHistory)'
    ]) {
      expect({ read, found: pattern.test(read) }).toEqual({ read, found: false });
    }
    // A write in a comment is not a writer.
    const commented = sampleSource('src/sidecar/x.ts', '// db.delete(providerPins)\nexport {};');
    expect(pattern.test(commented.code)).toBe(false);
  });
});
