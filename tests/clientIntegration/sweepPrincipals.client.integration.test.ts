/**
 * `sweepPrincipals` runs against the SHARED containers, so the property that matters is
 * not "does it drop things" but **"does it drop only its own"**. The seeded accounts —
 * `testuser`, `scram1user`, `scram256user` — sit on `admin` next to principals this suite
 * creates, and dropping one breaks every auth-mode case in the tree.
 *
 * No sidecar and no Mongo: a fake client is enough, because the whole helper is a name
 * match and two commands. It lives here rather than beside its subject because it is a
 * `tests/clientIntegration/` helper, and this is where a reader looks for it.
 */

import { sweepPrincipals } from '@tests/clientIntegration/sweepPrincipals';
import type { MongoClient } from 'mongodb';
import { describe, expect, it } from 'vitest';

interface FakeDb {
  users: string[];
  roles: string[];
}

/** A client over an in-memory picture of `usersInfo` / `rolesInfo`, recording every drop. */
function fakeClient(dbs: Record<string, FakeDb>) {
  const dropped: string[] = [];
  const client = {
    db: (name: string) => ({
      command: async (spec: Record<string, unknown>) => {
        const state = dbs[name];
        if (!state) throw new Error(`no such db ${name}`);
        if ('usersInfo' in spec) return { users: state.users.map((user) => ({ user })) };
        if ('rolesInfo' in spec) return { roles: state.roles.map((role) => ({ role })) };
        if ('dropUser' in spec) {
          const user = String(spec['dropUser']);
          dropped.push(`user:${name}.${user}`);
          state.users = state.users.filter((u) => u !== user);
          return { ok: 1 };
        }
        if ('dropRole' in spec) {
          const role = String(spec['dropRole']);
          dropped.push(`role:${name}.${role}`);
          state.roles = state.roles.filter((r) => r !== role);
          return { ok: 1 };
        }
        throw new Error(`unexpected command ${JSON.stringify(spec)}`);
      }
    })
  } as unknown as MongoClient;
  return { client, dropped, dbs };
}

describe('sweepPrincipals', () => {
  it('drops only names matching one of its prefixes, and leaves the seeded accounts', async () => {
    const fake = fakeClient({
      admin: {
        // The three seeded container accounts, plus one leaked principal and two names
        // that are close but must not match.
        users: [
          'testuser',
          'scram1user',
          'scram256user',
          'atlas_temp_123456',
          'atlas_temp',
          'atlas_temporary_123456'
        ],
        roles: ['modal_role_123456', 'someone_elses_role']
      }
    });

    await sweepPrincipals(fake.client, {
      dbs: ['admin'],
      prefixes: ['atlas_temp', 'modal_role']
    });

    expect(fake.dbs['admin']!.users).toEqual([
      'testuser',
      'scram1user',
      'scram256user',
      // No run stamp, so not one of ours.
      'atlas_temp',
      // A LONGER prefix that happens to start with ours — the `_[0-9]+$` anchor is what
      // keeps this out, and it is the case a bare `startsWith` would get wrong.
      'atlas_temporary_123456'
    ]);
    expect(fake.dbs['admin']!.roles).toEqual(['someone_elses_role']);
  });

  it('sweeps every database it is given, users and roles alike', async () => {
    const fake = fakeClient({
      admin: { users: ['atlas_temp_1'], roles: [] },
      $external: { users: ['CN=external_2'], roles: [] },
      fixture_db: { users: ['alpha_reader_3'], roles: ['orders_reader_4'] }
    });

    await sweepPrincipals(fake.client, {
      dbs: ['admin', '$external', 'fixture_db'],
      prefixes: ['atlas_temp', 'CN=external', 'alpha_reader', 'orders_reader']
    });

    expect(fake.dropped).toEqual([
      'user:admin.atlas_temp_1',
      'user:$external.CN=external_2',
      'user:fixture_db.alpha_reader_3',
      'role:fixture_db.orders_reader_4'
    ]);
  });

  it('does not fail the suite when the server refuses everything', async () => {
    // A database dropped by a previous teardown, or a principal another sweep just took.
    // Cleanup that throws would fail the run it was meant to protect.
    const client = {
      db: () => ({
        command: async () => {
          throw new Error('not authorized');
        }
      })
    } as unknown as MongoClient;

    await expect(
      sweepPrincipals(client, { dbs: ['admin', 'gone'], prefixes: ['anything'] })
    ).resolves.toBeUndefined();
  });
});
