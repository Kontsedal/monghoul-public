import { afterEach, describe, expect, it } from 'bun:test';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { PostgresqlProfilesRepository } from '@sidecar/providers/postgresql/contract/postgresqlProfilesRepository';
import { ProviderProfilesModel } from '@sidecar/providers/profile/providerProfilesModel';
import { ProviderProfilesRepository } from '@sidecar/providers/profile/providerProfilesRepository';
import { ProfileNotFoundError } from '@sidecar/providers/providerUnavailable';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { type TestSecretsState, testSecretsProvider } from '@tests/helpers/secrets';

/**
 * An identical save in each secret state. A profile is written in one state, read back in another
 * the way the connection modal reads it, and saved unchanged: no byte of the row changes, envelopes
 * included, and the revision stays.
 */

const paths: string[] = [];
afterEach(() => {
  for (const path of paths.splice(0)) cleanupTestDatabase(path);
});

function store() {
  const { db, sqlite, path } = createTestDatabase(
    `profile-secret-states-${Math.random().toString(36).slice(2, 8)}`
  );
  paths.push(path);
  const codec = (state: TestSecretsState) =>
    new ConnectionsRepository(db, testSecretsProvider(state));
  const model = (state: TestSecretsState) =>
    new ProviderProfilesModel(
      new ProviderProfilesRepository(
        codec(state),
        new PostgresqlProfilesRepository(db, testSecretsProvider(state))
      )
    );
  const row = (id: string) =>
    sqlite.query('SELECT * FROM connections WHERE id = ?').get(id) as Record<string, unknown>;
  return { sqlite, codec, model, row };
}

const PROFILE = {
  name: 'Prod',
  uri: 'mongodb://app@db.example:27017/?authSource=admin',
  connectionMode: 'form' as const,
  authMethod: 'username-password',
  username: 'app',
  password: 'secret-a',
  savePassword: true,
  sshConfig: {
    enabled: true,
    host: 'bastion.example',
    port: 22,
    username: 'tunnel',
    authMethod: 'password' as const,
    password: 'ssh-secret'
  }
};

/** [the state that wrote the row, the state that reads and saves it] */
const CASES: [TestSecretsState, TestSecretsState][] = [
  ['keychain', 'keychain'],
  ['legacy', 'legacy'],
  // The key did not arrive: every secret reads as empty, and the preserve rules keep the stored.
  ['keychain', 'degraded'],
  // Another key arrived: the v2 envelopes are unreadable, and kept as they are.
  ['keychain', 'mismatch']
];

describe('an identical save in each secret state', () => {
  for (const [writer, reader] of CASES) {
    it(`written in ${writer}, saved in ${reader}: no byte changes and the revision stays`, async () => {
      const { model, codec, row, sqlite } = store();
      const created = await model(writer).create(PROFILE as never);
      sqlite.query('UPDATE connections SET updated_at = 1000 WHERE id = ?').run(created.id);
      const before = row(created.id);
      const read = await codec(reader).getConfigById(created.id);
      if (!read) throw new Error('the profile did not read back');

      const write = await model(reader).edit(read);

      expect(write).toEqual({ changedColumns: [], revision: 1, bumped: false });
      expect(row(created.id)).toEqual(before);
    });
  }

  it('written in legacy, saved unchanged in mismatch: the legacy envelopes move onto the key, once', async () => {
    // v1's deliberate upgrade (degradedSecrets.unit.test.ts): a launch with a working key re-seals a
    // readable legacy secret under it. The secret column changes, so the revision goes up once,
    // and the next identical save writes nothing.
    const { model, codec, row } = store();
    const created = await model('legacy').create(PROFILE as never);
    const read = await codec('mismatch').getConfigById(created.id);
    if (!read) throw new Error('the profile did not read back');

    const first = await model('mismatch').edit(read);
    const again = await model('mismatch').edit(
      (await codec('mismatch').getConfigById(created.id)) as never
    );

    expect([first.changedColumns.sort(), first.revision]).toEqual([['authConfig', 'sshConfig'], 2]);
    expect(String(row(created.id)['auth_config'])).toContain('$ENC$v2.');
    expect(again).toEqual({ changedColumns: [], revision: 2, bumped: false });
  });

  it('a changed password in a readable state is sealed again and raises the revision once', async () => {
    const { model, codec, row } = store();
    const created = await model('keychain').create(PROFILE as never);
    const envelope = (row(created.id)['auth_config'] as string).toString();
    const read = await codec('keychain').getConfigById(created.id);
    if (!read) throw new Error('the profile did not read back');

    const write = await model('keychain').edit({ ...read, password: 'secret-b' });

    expect([write.changedColumns, write.bumped]).toEqual([['authConfig'], true]);
    expect(String(row(created.id)['auth_config'])).not.toBe(envelope);
    expect((await codec('keychain').getConfigById(created.id))?.password).toBe('secret-b');
  });

  it('the codec refuses an edit of a row that does not exist', async () => {
    const { codec } = store();
    const error = await rejection(
      codec('keychain').update({ id: 'missing', name: 'X', uri: 'mongodb://x' } as never)
    );
    expect(error).toBeInstanceOf(ProfileNotFoundError);
  });
});
