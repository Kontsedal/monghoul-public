import { afterEach, describe, expect, it } from 'bun:test';
import { PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { fingerprintOf } from '@sidecar/platform/secrets/secretKey';
import { migrateSecrets } from '@sidecar/platform/storage/secretsMigration';
import { ProviderUnavailableError } from '@sidecar/providers/providerUnavailable';
import { createTestDatabase } from '@tests/helpers/database';
import { rejection } from '@tests/helpers/rejection';
import { testRootKey, testSecretsProvider } from '@tests/helpers/secrets';

/**
 * A profile row with no URI. The column allows NULL, for providers other than MongoDB. The
 * MongoDB row codec never decodes a MongoDB row that has none, and the secrets sweep leaves it
 * as it is; a PostgreSQL row with no URI is an unsupported profile.
 */

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

function store() {
  const created = createTestDatabase('profile-without-uri');
  open.push(created.sqlite);
  const insert = created.sqlite.query(
    'INSERT INTO connections (id, provider_id, name, uri, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 1, 1)'
  );
  insert.run('m1', 'mongodb', 'Mongo', 'mongodb://localhost:27017', 0);
  insert.run('m2', 'mongodb', 'No URI', null, 1);
  insert.run('pg1', 'postgresql', 'Postgres', null, 2);
  const repo = new ConnectionsRepository(created.db, testSecretsProvider('keychain'));
  return { ...created, repo };
}

describe('the MongoDB row codec and a row with no URI', () => {
  it('the readers leave out a MongoDB row with no URI and the PostgreSQL row', async () => {
    const { repo } = store();

    expect((await repo.getAll()).map((c) => c.id)).toEqual(['m1']);
    expect((await repo.list()).map((c) => c.id)).toEqual(['m1']);
    // The summaries list every row; the two undecodable ones are unsupported.
    expect((await repo.summaries()).map((s) => [s.id, s.availability])).toEqual([
      ['m1', 'available'],
      ['m2', 'unsupported'],
      ['pg1', 'unsupported']
    ]);
    // Every row still counts and keeps its name (the name check, the sidebar sync).
    expect(await repo.count()).toBe(3);
    expect(await repo.nameExists('No URI')).toBe(true);
    expect(await repo.allIds()).toEqual(['m1', 'm2', 'pg1']);
  });

  it('a read or an edit by ID answers PROVIDER_UNAVAILABLE and names no URI', async () => {
    const { repo, sqlite } = store();
    const before = sqlite.query("SELECT * FROM connections WHERE id = 'm2'").get();

    const read = await rejection<ProviderUnavailableError>(repo.getConfigById('m2'));
    expect(read).toBeInstanceOf(ProviderUnavailableError);
    expect(read.code).toBe(PROVIDER_UNAVAILABLE);
    expect(read.message).toBe(
      `Connection m2 is unavailable (${PROVIDER_UNAVAILABLE}): its saved mongodb profile has no URI.`
    );
    const edit = await rejection<ProviderUnavailableError>(
      repo.update({ id: 'm2', name: 'No URI', uri: 'mongodb://h' } as never)
    );
    expect(edit).toBeInstanceOf(ProviderUnavailableError);
    expect(sqlite.query("SELECT * FROM connections WHERE id = 'm2'").get()).toEqual(before);
    // The PostgreSQL row names its provider: registered, so the MongoDB path refuses it.
    const other = await rejection<ProviderUnavailableError>(repo.getConfigById('pg1'));
    expect(other.message).toContain('it is a postgresql connection');
  });

  it('the safe read answers the identity of a MongoDB row with no URI', async () => {
    const { repo } = store();

    expect(await repo.profileForView('m2')).toEqual({
      availability: 'unsupported',
      identity: { id: 'm2', providerId: 'mongodb', name: 'No URI', color: null, configRevision: 1 }
    });
    expect((await repo.profileForView('m1'))?.availability).toBe('available');
  });
});

describe('the secrets sweep and a row with no URI', () => {
  it('leaves a MongoDB row with no URI and its envelope as they are', async () => {
    const { sqlite } = store();
    const secrets = await testSecretsProvider('keychain')();
    // A plain-text password in a row the sweep reads is sealed. The control is m1.
    for (const id of ['m1', 'm2']) {
      sqlite
        .query('UPDATE connections SET auth_config = ? WHERE id = ?')
        .run(JSON.stringify({ password: 'plain-text' }), id);
    }
    const before = sqlite.query("SELECT * FROM connections WHERE id IN ('m2', 'pg1')").all();

    const result = migrateSecrets(sqlite, secrets, fingerprintOf(testRootKey(1)));

    expect(sqlite.query("SELECT * FROM connections WHERE id IN ('m2', 'pg1')").all()).toEqual(
      before
    );
    expect(result.unreadable).toBe(0);
    expect(result.secrets).toBe(1);
    const control = sqlite.query("SELECT auth_config FROM connections WHERE id = 'm1'").get() as {
      auth_config: string;
    };
    expect(control.auth_config).not.toContain('plain-text');
  });
});
