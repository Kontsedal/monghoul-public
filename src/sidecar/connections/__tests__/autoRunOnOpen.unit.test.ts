import { afterEach, describe, expect, it } from 'bun:test';
import { ConnectionsRepository } from '@sidecar/connections/connectionsRepository';
import { createTestDatabase } from '@tests/helpers/database';
import { testSecretsProvider } from '@tests/helpers/secrets';

/**
 * Run on open is on by default, as `autoExplain`: only an explicit off is stored, as 0. No value
 * and an old 1 (the stored "on" of an earlier build) are on.
 */

const open: { close: () => void }[] = [];
afterEach(() => {
  for (const sqlite of open.splice(0)) sqlite.close();
});

describe('a connection runs a tab on open by default', () => {
  it('reads no value and an old 1 as on, and 0 as off', async () => {
    const created = createTestDatabase('auto-run-on-open');
    open.push(created.sqlite);
    const insert = created.sqlite.query(
      'INSERT INTO connections (id, provider_id, name, uri, sort_order, auto_run_on_open, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1)'
    );
    insert.run('none', 'mongodb', 'None', 'mongodb://localhost:27017', 0, null);
    insert.run('off', 'mongodb', 'Off', 'mongodb://localhost:27017', 1, 0);
    insert.run('old', 'mongodb', 'Old on', 'mongodb://localhost:27017', 2, 1);
    const repo = new ConnectionsRepository(created.db, testSecretsProvider('keychain'));
    const byId = Object.fromEntries((await repo.getAll()).map((c) => [c.id, c.autoRunOnOpen]));
    expect(byId).toEqual({ none: undefined, off: false, old: undefined });
  });
});
