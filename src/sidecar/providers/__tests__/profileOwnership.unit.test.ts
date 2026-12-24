import { describe, expect, it } from 'bun:test';
import type { ConnectionsModel } from '@sidecar/connections/connectionsModel';
import * as sessionPasswords from '@sidecar/providers/profile/sessionPasswords';
import { readSources, type SourceFile, sampleSource } from '@tests/helpers/sourceCode';

/**
 * Who may write profile rows. These tests fail if a route writes storage SQL directly or if a
 * provider service imports a repository instead of a model. Each rule matches the parsed code, so
 * a comment neither counts nor hides a hit, and each has a planted violation it must catch.
 */

const files = readSources('src/sidecar').map((file) =>
  Object.assign(file, { short: file.name.slice('src/sidecar/'.length) })
);
const named = (short: string) => {
  const file = files.find((each) => each.short === short);
  if (!file) throw new Error(`no ${short}: a rename must update this rule`);
  return file;
};
const shortNames = (list: Array<SourceFile & { short: string }>) =>
  list.map((file) => file.short).sort();

/** Whether `file` imports a module whose path ends with `module`. */
const imports = (file: SourceFile, module: string) =>
  file.imports.some((each) => each.specifier === module || each.specifier.endsWith(`/${module}`));

/** A write of the connections table: by Drizzle, or by raw SQL in a string. */
const CONNECTIONS_WRITE =
  /\.(insert|update|delete)\(\s*schema\.connections\b|(INSERT INTO|INSERT OR [A-Z]+ INTO|UPDATE|DELETE FROM)\s+connections\b/;
const writesConnections = (file: SourceFile) => CONNECTIONS_WRITE.test(file.code);

/** The keys of each `.set({...})` chained on `.update(schema.connections)`. */
function connectionsSets(file: SourceFile): string[][] {
  return file
    .callSites()
    .filter((site) => {
      if (!site.name.endsWith('.set') || site.callee.type !== 'MemberExpression') return false;
      const update = site.callee.object as { type: string; arguments?: unknown[] };
      const inner = file
        .callSites()
        .find((each) => each.callee === (update as { callee?: unknown }).callee);
      return (
        update.type === 'CallExpression' &&
        inner?.name.endsWith('.update') === true &&
        inner.args[0] !== undefined &&
        file.textOf(inner.args[0]) === 'schema.connections'
      );
    })
    .map((site) => {
      const object = site.args[0] as { properties?: Array<{ key: { name: string } }> } | undefined;
      return (object?.properties ?? []).map((property) => property.key.name);
    });
}

describe('the profile owner', () => {
  it('a provider service imports a model, not a repository', () => {
    const repository = (file: SourceFile) =>
      file.imports.some((each) => /Repository$/.test(each.specifier));
    const services = files.filter((f) => /^providers\/.*Service\.ts$/.test(f.short));
    // The control: the services exist, and the matcher sees the repositories other files import.
    expect(services.length).toBeGreaterThan(0);
    expect(files.filter(repository).length).toBeGreaterThan(5);
    expect(shortNames(services.filter(repository))).toEqual([]);
    expect(
      repository(
        sampleSource('src/sidecar/providers/xService.ts', "import { R } from './xRepository';")
      )
    ).toBe(true);
  });

  it('only the profile repository, and app.ts that builds it, hold the row codec besides its model', () => {
    expect(shortNames(files.filter((f) => imports(f, 'connectionsRepository')))).toEqual([
      'app.ts',
      'connections/connectionsModel.ts',
      // The factory that builds the profile model for the app.
      'providers/profile/profileCodecs.ts',
      'providers/profile/providerProfilesRepository.ts'
    ]);
    const planted = sampleSource(
      'src/sidecar/x.ts',
      "// import { C } from './connections/connectionsRepository';\nimport type { C } from '../connections/connectionsRepository';"
    );
    // A type import holds the codec too; a comment does not.
    expect(planted.imports.map((each) => each.specifier)).toEqual([
      '../connections/connectionsRepository'
    ]);
    expect(imports(planted, 'connectionsRepository')).toBe(true);
  });

  it('only the profile repository, and the factory that builds it, hold the SQL row codecs', () => {
    const holders = (codec: string) => shortNames(files.filter((f) => imports(f, codec)));
    expect(holders('postgresqlProfilesRepository')).toEqual([
      'providers/profile/profileCodecs.ts',
      'providers/profile/providerProfilesRepository.ts'
    ]);
    expect(holders('clickhouseProfilesRepository')).toEqual(['providers/profile/profileCodecs.ts']);
    expect(holders('sqliteProfilesRepository')).toEqual(['providers/profile/profileCodecs.ts']);
    // Redis shares the SQL codec.
    expect(holders('redisProfilesRepository')).toEqual(['providers/profile/profileCodecs.ts']);
    // The generic codec: the four engines' codecs, the repository's types, the model's types.
    expect(holders('sql/profile/sqlProfilesRepository')).toEqual([
      'providers/clickhouse/clickhouseProfilesRepository.ts',
      'providers/postgresql/contract/postgresqlProfilesRepository.ts',
      'providers/profile/providerProfilesModel.ts',
      'providers/profile/providerProfilesRepository.ts',
      'providers/redis/redisProfilesRepository.ts',
      'providers/sqlite/sqliteProfilesRepository.ts'
    ]);
  });

  it('app.ts builds the codec and calls none of its profile writes', () => {
    const app = named('app.ts');
    const write = /^connectionsRepo\.(add|update|delete|checkDelete)$/;
    // The control: app.ts builds the codec, a call the matcher sees.
    expect(app.calls).toContain('new ConnectionsRepository');
    expect(app.calls.filter((name) => write.test(name))).toEqual([]);
    expect(
      sampleSource('src/sidecar/app.ts', 'connectionsRepo.delete(id);').calls.filter((name) =>
        write.test(name)
      )
    ).toEqual(['connectionsRepo.delete']);
  });

  it('the connections model holds the codec as a read-only type, so it writes no profile', () => {
    // A type rule: `bun run typecheck` fails when the model's codec type gains a write.
    type Held = ConstructorParameters<typeof ConnectionsModel>[0];
    type ProfileWrite =
      'add' | 'update' | 'updateDisplay' | 'setHostKey' | 'checkDelete' | 'delete';
    const holdsNoWrite: [Extract<keyof Held, ProfileWrite>] extends [never] ? true : never = true;
    // The planted violation: a type that holds `add` fails the same check.
    // @ts-expect-error `add` is a profile write.
    const plantedFails: [Extract<'add' | 'list', ProfileWrite>] extends [never] ? true : never =
      true;
    expect([holdsNoWrite, plantedFails]).toEqual([true, true]);
  });

  it('no route, tool or service writes connections SQL: only the persistence layer does', () => {
    // `profileDelete.ts` is the codec's delete transaction, and `profileHostKey.ts` its
    // host-key write; the cases below hold that only the codec calls them.
    const outside = files.filter(
      (f) =>
        !/(Repository|Model)\.ts$/.test(f.short) &&
        !f.short.startsWith('platform/storage/') &&
        f.short !== 'connections/profileDelete.ts' &&
        f.short !== 'connections/profileHostKey.ts' &&
        f.short !== 'connections/profileFilterConfig.ts' &&
        f.short !== 'connections/storedPasswords.ts'
    );
    expect(shortNames(outside.filter(writesConnections))).toEqual([]);
  });

  /**
   * Each writer of the table is named with its role, so a new one fails here until it is
   * classified. The migration stages under `platform/storage/stages/` reshape a landed store once
   * and are out of scope.
   */
  it('every writer of the connections table is named', () => {
    const writers = files.filter(
      (f) => !f.short.startsWith('platform/storage/stages/') && writesConnections(f)
    );
    expect(shortNames(writers)).toEqual([
      // The row codec, whose profile writes only the profile repository reaches.
      'connections/connectionsRepository.ts',
      // The codec's delete transaction and host-key write.
      'connections/profileDelete.ts',
      // The tree's Hide and Show Again: the filter_config view column alone, revision kept.
      'connections/profileFilterConfig.ts',
      'connections/profileHostKey.ts',
      // The choice with no credential store: deletes the stored passwords, on the user's word.
      'connections/storedPasswords.ts',
      // The startup secrets sweep, before any profile owner exists.
      'platform/storage/secretsMigration.ts',
      // The catalog's narrow write of the server version it read.
      'providers/mongodb/catalog/mongoCatalogRepository.ts',
      // The SQL row codec, whose writes only the profile repository reaches. It serves every SQL
      // engine.
      'providers/sql/profile/sqlProfilesRepository.ts'
    ]);
  });

  it('the connections write check sees Drizzle and SQL writes, and skips comments and reads', () => {
    const planted = (text: string) => writesConnections(sampleSource('src/sidecar/x.ts', text));
    expect(planted('db.insert(schema.connections).values(row);')).toBe(true);
    expect(planted("sqlite.run('UPDATE connections SET name = ?');")).toBe(true);
    expect(planted("sqlite.run('INSERT OR REPLACE INTO connections (id) VALUES (?)');")).toBe(true);
    expect(planted('db.select().from(schema.connections);')).toBe(false);
    expect(planted('// db.delete(schema.connections)\nexport {};')).toBe(false);
  });

  it("the catalog's write to the connections table sets only the server version", () => {
    expect(connectionsSets(named('providers/mongodb/catalog/mongoCatalogRepository.ts'))).toEqual([
      ['serverVersion']
    ]);
    const planted = sampleSource(
      'src/sidecar/x.ts',
      'tx.update(schema.connections).set({ serverVersion, name }).run();'
    );
    expect(connectionsSets(planted)).toEqual([['serverVersion', 'name']]);
  });

  it('only the row codecs run the delete transaction', () => {
    // `profileDelete.ts` defines the transaction and does not call it.
    expect(shortNames(files.filter((f) => f.callsName('deleteProfileRows')))).toEqual([
      'connections/connectionsRepository.ts',
      // The SQL row codec, shared by every SQL engine.
      'providers/sql/profile/sqlProfilesRepository.ts'
    ]);
  });

  it('only the profile service and the generation end write the session passwords', () => {
    const writes = (file: SourceFile) =>
      ['setSessionPassword', 'clearSessionPassword', '__clearSessionPasswordsForTests'].some(
        (name) => file.callsName(name)
      );
    const writers = files.filter(
      (f) => f.short !== 'providers/profile/sessionPasswords.ts' && writes(f)
    );
    expect(shortNames(writers)).toEqual([
      'providers/profile/profileResources.ts',
      'providers/profile/providerProfilesService.ts'
    ]);
  });

  it('no production code forgets every session password at once', () => {
    const callers = files.filter(
      (f) =>
        f.short !== 'providers/profile/sessionPasswords.ts' &&
        f.callsName('__clearSessionPasswordsForTests')
    );
    expect(shortNames(callers)).toEqual([]);
    // The module offers the clear-all to tests alone, under a name that says so.
    expect(typeof sessionPasswords.__clearSessionPasswordsForTests).toBe('function');
    expect('clearAllSessionPasswords' in sessionPasswords).toBe(false);
  });

  it('only the row codec runs the host-key write', () => {
    // `profileHostKey.ts` defines the write and does not call it.
    expect(shortNames(files.filter((f) => f.callsName('writeHostKey')))).toEqual([
      'connections/connectionsRepository.ts'
    ]);
    // The control for the call rules: a call is found by its last name, a comment is not.
    const planted = sampleSource('src/sidecar/x.ts', '// writeHostKey(a)\nrepo.writeHostKey(a);');
    expect(planted.calls).toEqual(['repo.writeHostKey']);
    expect(planted.callsName('writeHostKey')).toBe(true);
  });
});
