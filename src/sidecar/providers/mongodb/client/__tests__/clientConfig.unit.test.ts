import { describe, expect, it } from 'bun:test';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { clientConfigKey } from '@sidecar/providers/mongodb/client/clientConfig';

/**
 * The key the pools compare before they open a client again: a field a client is opened with
 * changes it, and a display, view or run policy field does not.
 */

const BASE: ConnectionData = {
  id: 'p1',
  name: 'Prod',
  uri: 'mongodb://db.example:27017',
  configRevision: 1,
  timeout: 30000,
  authMethod: 'username-password',
  username: 'app',
  password: 'secret'
};

describe('clientConfigKey', () => {
  it('a field a client is opened with changes the key', () => {
    const changes: Partial<ConnectionData>[] = [
      { uri: 'mongodb://other:27017' },
      { password: 'another' },
      { username: 'admin' },
      { authMethod: 'x509' },
      { timeout: 9000 },
      { readPreference: 'secondary' },
      { replicaSetName: 'rs0' },
      { sshConfig: { enabled: true, host: 'bastion', port: 22, username: 'u' } as never },
      { sslConfig: { enabled: true } as never },
      { awsSecretAccessKey: 'k' },
      // An unknown field counts: the safe side is a client that opens again.
      { someLaterField: 1 } as never
    ];
    for (const change of changes) {
      expect({
        change,
        same: clientConfigKey({ ...BASE, ...change }) === clientConfigKey(BASE)
      }).toEqual({ change, same: false });
    }
  });

  it('a display, view, run policy or cached field keeps the key', () => {
    const changes: Partial<ConnectionData>[] = [
      { configRevision: 7 },
      { name: 'Renamed' },
      { color: '#ff0000' },
      { dbFilterMode: 'allow', filteredDatabases: ['shop'] },
      { resultCap: 50 },
      { autoExplain: true },
      { autoRunOnOpen: true },
      // A toggle of Stage edits does not close the client.
      { stageEdits: true },
      { writeProtection: { enabled: true } },
      { serverVersion: '8.0.0' }
    ];
    for (const change of changes) {
      expect({
        change,
        same: clientConfigKey({ ...BASE, ...change }) === clientConfigKey(BASE)
      }).toEqual({ change, same: true });
    }
  });

  it('the key is a digest: no secret in readable form, and field order does not matter', () => {
    const key = clientConfigKey(BASE);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain('secret');
    const reordered = Object.fromEntries(Object.entries(BASE).reverse()) as ConnectionData;
    expect(clientConfigKey(reordered)).toBe(key);
  });
});
