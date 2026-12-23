import { describe, expect, it } from 'bun:test';
import {
  changesServerIdentity,
  createProfileResources,
  obsoletesSessionPassword
} from '@sidecar/providers/profile/profileResources';
import {
  clearSessionPassword,
  hasSessionPassword,
  setSessionPassword
} from '@sidecar/providers/profile/sessionPasswords';

/** How a profile's generation ends. */

function owners(fail: 'pool' | 'monitor' | null = null) {
  const closed: string[] = [];
  const close = (name: 'pool' | 'monitor') => async (id: string, below?: number) => {
    closed.push(below === undefined ? `${name}:${id}` : `${name}:${id}<${below}`);
    if (fail === name) throw new Error(`${name} close failed`);
  };
  return {
    closed,
    owners: {
      connectionPool: { close: close('pool') } as never,
      monitoringClientPool: { invalidate: close('monitor') } as never
    }
  };
}

const edit = (...changedColumns: string[]) => ({ changedColumns, revision: 4 });

describe('profile resources', () => {
  it('a dispose closes the pooled and the monitoring client of the profile', async () => {
    const { closed, owners: o } = owners();
    await createProfileResources(o).dispose('p1', 'disconnect');
    expect(closed.sort()).toEqual(['monitor:p1', 'pool:p1']);
  });

  it('one close that fails does not keep the other open', async () => {
    for (const fail of ['pool', 'monitor'] as const) {
      const { closed, owners: o } = owners(fail);
      await createProfileResources(o).dispose('p1', 'delete');
      expect(closed.sort()).toEqual(['monitor:p1', 'pool:p1']);
    }
  });

  it('an edit of what a client is opened with closes only the clients of older revisions', async () => {
    for (const column of ['uri', 'timeout', 'sshConfig', 'readPreference']) {
      const { closed, owners: o } = owners();
      await createProfileResources(o).dispose('p1', 'edit', edit(column));
      expect(closed.sort()).toEqual(['monitor:p1<4', 'pool:p1<4']);
    }
  });

  it('a run policy edit closes nothing, so a running query goes on', async () => {
    for (const columns of [
      ['resultCap'],
      ['autoExplain'],
      ['autoRunOnOpen'],
      ['writeProtection'],
      ['storeResultDocs'],
      ['resultCap', 'writeProtection']
    ]) {
      const { closed, owners: o } = owners();
      await createProfileResources(o).dispose('p1', 'edit', edit(...columns));
      expect({ columns, closed }).toEqual({ columns, closed: [] });
    }
    // A policy edit together with a client field closes the clients.
    const { closed, owners: o } = owners();
    await createProfileResources(o).dispose('p1', 'edit', edit('resultCap', 'timeout'));
    expect(closed).toHaveLength(2);
  });

  it('the session password goes on a delete and a disconnect; an edit leaves it to the profile service', async () => {
    const resources = createProfileResources(owners().owners);
    // The service forgets it in the edit's critical section when the identity changed, so a
    // close that waits on the network cannot undo a newer save's password.
    const cases: [Parameters<typeof resources.dispose>[1], string[], boolean][] = [
      ['delete', [], false],
      ['disconnect', [], false],
      ['edit', ['timeout'], true],
      ['edit', ['writeProtection', 'resultCap'], true],
      ['edit', ['uri'], true],
      ['edit', ['sshConfig'], true],
      ['edit', ['authConfig'], true]
    ];
    for (const [reason, columns, kept] of cases) {
      setSessionPassword('p1', 'typed');
      await resources.dispose('p1', reason, reason === 'edit' ? edit(...columns) : undefined);
      expect({ reason, columns, kept: hasSessionPassword('p1') }).toEqual({
        reason,
        columns,
        kept
      });
      clearSessionPassword('p1');
    }
  });

  it('a TLS edit makes a typed password obsolete, and keeps the catalog listings', () => {
    for (const column of ['uri', 'host', 'port', 'connectionMode', 'sshConfig', 'authConfig']) {
      expect({
        column,
        both: [changesServerIdentity, obsoletesSessionPassword].map((f) => f([column]))
      }).toEqual({ column, both: [true, true] });
    }
    expect(obsoletesSessionPassword(['sslConfig'])).toBe(true);
    expect(obsoletesSessionPassword(['timeout', 'sslConfig'])).toBe(true);
    expect(changesServerIdentity(['sslConfig'])).toBe(false);
    for (const column of ['timeout', 'resultCap', 'writeProtection', 'name', 'readPreference']) {
      expect({ column, obsolete: obsoletesSessionPassword([column]) }).toEqual({
        column,
        obsolete: false
      });
    }
  });

  it('a generation end closes the catalog client too, and a delete forgets the schema store entries', async () => {
    const catalogClosed: string[] = [];
    const forgotten: string[] = [];
    const { owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      catalogClients: {
        closeProfile: async (id: string, below?: number) => {
          catalogClosed.push(below === undefined ? id : `${id}<${below}`);
        }
      } as never,
      forgetCatalog: (id) => forgotten.push(id)
    });
    await resources.dispose('p1', 'disconnect');
    await resources.dispose('p2', 'edit', edit('uri'));
    await resources.dispose('p3', 'edit', edit('resultCap'));
    await resources.dispose('p4', 'delete');
    // A run policy edit closes no client; every other end closes the catalog client, and an
    // edit only the clients older than its revision.
    expect(catalogClosed).toEqual(['p1', 'p2<4', 'p4']);
    expect(forgotten).toEqual(['p4']);
  });

  it('a generation end closes the admin clients too, a run policy edit none', async () => {
    const adminClosed: string[] = [];
    const { owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      adminClients: {
        closeProfile: async (id: string, below?: number) => {
          adminClosed.push(below === undefined ? id : `${id}<${below}`);
        }
      } as never
    });
    await resources.dispose('p1', 'disconnect');
    await resources.dispose('p2', 'edit', edit('uri'));
    await resources.dispose('p3', 'edit', edit('resultCap'));
    await resources.dispose('p4', 'delete');
    expect(adminClosed).toEqual(['p1', 'p2<4', 'p4']);
  });

  it('a generation end stops the schema background runs, a run policy edit none', async () => {
    const stopped: string[] = [];
    const { owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      stopSchema: (id, reason) => {
        stopped.push(`${id}:${reason}`);
      }
    });
    await resources.dispose('p1', 'disconnect');
    await resources.dispose('p2', 'edit', edit('uri'));
    await resources.dispose('p3', 'edit', edit('resultCap'));
    await resources.dispose('p4', 'delete');
    expect(stopped).toEqual(['p1:disconnect', 'p2:edit', 'p4:delete']);
  });

  it("a Redis profile's edit closes its generations below the new revision; a delete and a disconnect close them all", async () => {
    const redisClosed: string[] = [];
    const { closed, owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      closeRedis: async (id, below) => {
        redisClosed.push(below === undefined ? id : `${id}<${below}`);
      }
    });
    // A Redis client-key edit reports the SQL client column (providerProfilesService.editSql).
    await resources.dispose('p1', 'edit', edit('postgresqlClientKey'));
    await resources.dispose('p2', 'edit', edit('resultCap'));
    await resources.dispose('p3', 'delete');
    await resources.dispose('p4', 'disconnect');
    // `below` keeps the clients of the new revision; no `below` closes every lease, the browse
    // connection and the tunnel at once (`RedisConnections.close`).
    expect(redisClosed).toEqual(['p1<4', 'p3', 'p4']);
    expect(closed).not.toContain('pool:p2');
  });

  it('a Redis close that fails does not keep the other clients open', async () => {
    const { closed, owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      closeRedis: async () => {
        throw new Error('redis close failed');
      }
    });
    await resources.dispose('p1', 'delete');
    expect(closed.sort()).toEqual(['monitor:p1', 'pool:p1']);
  });

  it('a delete forgets every cached Atlas token, a disconnect and an edit none', async () => {
    let forgotten = 0;
    const { owners: o } = owners();
    const resources = createProfileResources({
      ...o,
      forgetAtlasTokens: () => {
        forgotten++;
      }
    });
    await resources.dispose('p1', 'disconnect');
    await resources.dispose('p2', 'edit', edit('uri'));
    expect(forgotten).toBe(0);
    await resources.dispose('p3', 'delete');
    expect(forgotten).toBe(1);
  });
});
