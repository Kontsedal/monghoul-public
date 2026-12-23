import { describe, expect, it } from 'bun:test';
import {
  type AtlasApiClient,
  AtlasApiError
} from '@sidecar/providers/mongodb/atlas/atlasApiClient';
import {
  AtlasUserProvider,
  deriveAtlasCapability
} from '@sidecar/providers/mongodb/users/atlasUserProvider';
import { rejection } from '@tests/helpers/rejection';

interface Call {
  path: string;
  method: string;
  body?: unknown;
}

function fakeClient(handlers: {
  request?: (path: string, opts: { method?: string; body?: unknown }) => unknown;
  list?: (path: string) => unknown[];
}): { client: AtlasApiClient; calls: Call[] } {
  const calls: Call[] = [];
  const client = {
    request: async (path: string, opts: { method?: string; body?: unknown } = {}) => {
      calls.push({ path, method: opts.method ?? 'GET', body: opts.body });
      return handlers.request?.(path, opts);
    },
    list: async (path: string) => {
      calls.push({ path, method: 'LIST' });
      return handlers.list?.(path) ?? [];
    }
  };
  return { client: client as unknown as AtlasApiClient, calls };
}

describe('AtlasUserProvider — users', () => {
  it('lists and maps database users', async () => {
    const { client } = fakeClient({
      list: () => [{ username: 'joe', databaseName: 'admin', roles: [] }]
    });
    const users = await new AtlasUserProvider(client, 'p1').listUsers();
    expect(users[0]).toMatchObject({ _id: 'admin.joe', user: 'joe', db: 'admin' });
  });

  it('POSTs a SCRAM user with a password and mapped roles', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').createUser({
      db: 'admin',
      username: 'joe',
      password: 'pw',
      roles: [{ role: 'readWrite', db: 'app' }],
      scopes: [{ name: 'C0', type: 'CLUSTER' }]
    });
    expect(calls[0]).toEqual({
      path: '/groups/p1/databaseUsers',
      method: 'POST',
      body: {
        username: 'joe',
        databaseName: 'admin',
        roles: [{ roleName: 'readWrite', databaseName: 'app' }],
        password: 'pw',
        scopes: [{ name: 'C0', type: 'CLUSTER' }]
      }
    });
  });

  it('omits the password for $external users', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').createUser({
      db: '$external',
      username: 'CN=joe',
      password: 'ignored',
      roles: [],
      x509Type: 'CUSTOMER'
    });
    expect(calls[0]!.body).toEqual({
      username: 'CN=joe',
      databaseName: '$external',
      roles: [],
      x509Type: 'CUSTOMER'
    });
  });

  it('PATCHes roles via setUserRoles and DELETEs via dropUser', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    const provider = new AtlasUserProvider(client, 'p1');
    await provider.setUserRoles({
      user: 'joe',
      db: 'admin',
      desiredRoles: [{ role: 'read', db: 'app' }]
    });
    await provider.dropUser({ user: 'joe', db: 'admin' });
    expect(calls[0]).toEqual({
      path: '/groups/p1/databaseUsers/admin/joe',
      method: 'PATCH',
      body: { roles: [{ roleName: 'read', databaseName: 'app' }] }
    });
    expect(calls[1]).toMatchObject({
      path: '/groups/p1/databaseUsers/admin/joe',
      method: 'DELETE'
    });
  });
});

describe('AtlasUserProvider — roles', () => {
  it('POSTs a custom role with transposed actions', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').createRole({
      db: 'admin',
      role: 'r1',
      privileges: [{ resource: { db: 'app', collection: '' }, actions: ['find'] }],
      roles: [{ role: 'read', db: 'app' }]
    });
    expect(calls[0]).toEqual({
      path: '/groups/p1/customDBRoles/roles',
      method: 'POST',
      body: {
        roleName: 'r1',
        actions: [{ action: 'FIND', resources: [{ db: 'app' }] }],
        inheritedRoles: [{ role: 'read', db: 'app' }]
      }
    });
  });

  it('preserves inheritedRoles when PATCHing privileges (full-replace safety)', async () => {
    const { client, calls } = fakeClient({
      request: (_path, opts) =>
        opts.method === 'PATCH'
          ? {}
          : { roleName: 'r1', actions: [], inheritedRoles: [{ role: 'read', db: 'app' }] }
    });
    await new AtlasUserProvider(client, 'p1').setRolePrivileges({
      role: 'r1',
      db: 'admin',
      desiredPrivileges: [{ resource: { cluster: true }, actions: ['killop'] }]
    });
    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch!.body).toEqual({
      actions: [{ action: 'KILL_OP', resources: [{ cluster: true }] }],
      inheritedRoles: [{ role: 'read', db: 'app' }]
    });
  });

  it('synthesizes built-in roles without an API call', async () => {
    const { client, calls } = fakeClient({});
    const role = await new AtlasUserProvider(client, 'p1').getRole({
      role: 'readWrite',
      db: 'admin'
    });
    expect(role).toMatchObject({ role: 'readWrite', isBuiltin: true });
    expect(calls.length).toBe(0);
  });

  it('finds role members among users and inheriting roles', async () => {
    const { client } = fakeClient({
      list: (path) =>
        path.endsWith('/databaseUsers')
          ? [
              {
                username: 'joe',
                databaseName: 'admin',
                roles: [{ roleName: 'r1', databaseName: 'admin' }]
              },
              { username: 'ann', databaseName: 'admin', roles: [] }
            ]
          : [{ roleName: 'parent', inheritedRoles: [{ role: 'r1', db: 'admin' }] }]
    });
    const members = await new AtlasUserProvider(client, 'p1').getRoleMembers({
      role: 'r1',
      db: 'admin'
    });
    expect(members.users).toEqual([{ user: 'joe', db: 'admin' }]);
    expect(members.roles).toEqual([{ role: 'parent', db: 'admin' }]);
  });
});

// The cases below cover every read that has to tell "absent" from "failed", the profile PATCH's
// partial-update rules, the password refusal for external users, and the capability descriptor
// that decides whether the user-management tab is editable at all. A 404 read as an error shows a
// hard failure for a role that does not exist. A 404 read too generously hides a permissions
// problem behind an empty screen.

const notFound = () => new AtlasApiError(404, 'not found');
const forbidden = () => new AtlasApiError(403, 'forbidden');

describe('AtlasUserProvider — reads that may find nothing', () => {
  it('URL-encodes the database and username in the path', async () => {
    // A `$external` user's db starts with `$`, and an x.509 username is a full DN with slashes and
    // commas in it. Unencoded, either one changes which resource the request names.
    const { client, calls } = fakeClient({ request: () => ({ username: 'x', databaseName: 'y' }) });
    await new AtlasUserProvider(client, 'p1').getUser({
      user: 'CN=joe,OU=eng',
      db: '$external'
    });
    expect(calls[0]?.path).toBe('/groups/p1/databaseUsers/%24external/CN%3Djoe%2COU%3Deng');
  });

  it('answers null for a user Atlas does not have', async () => {
    const { client } = fakeClient({
      request: () => {
        throw notFound();
      }
    });
    expect(await new AtlasUserProvider(client, 'p1').getUser({ user: 'ghost', db: 'admin' })).toBe(
      null
    );
  });

  it('lets any other API failure through, rather than reporting "no such user"', async () => {
    const { client } = fakeClient({
      request: () => {
        throw forbidden();
      }
    });
    const error = await rejection(
      new AtlasUserProvider(client, 'p1').getUser({ user: 'joe', db: 'admin' })
    );
    expect((error as AtlasApiError).status).toBe(403);
  });

  it('answers null for a custom role that is not there', async () => {
    const { client } = fakeClient({
      request: () => {
        throw notFound();
      }
    });
    const role = await new AtlasUserProvider(client, 'p1').getRole({
      role: 'nope',
      db: 'admin'
    });
    expect(role).toBeNull();
  });

  it('maps a custom role it does find', async () => {
    const { client } = fakeClient({
      request: () => ({ roleName: 'auditor', actions: [], inheritedRoles: [] })
    });
    const role = await new AtlasUserProvider(client, 'p1').getRole({
      role: 'auditor',
      db: 'admin'
    });
    expect(role).toMatchObject({ role: 'auditor', isBuiltin: false });
  });
});

describe('AtlasUserProvider — listRoles', () => {
  it('returns only the custom roles by default', async () => {
    const { client } = fakeClient({ list: () => [{ roleName: 'auditor', actions: [] }] });
    const roles = await new AtlasUserProvider(client, 'p1').listRoles();
    expect(roles.map((r) => r.role)).toEqual(['auditor']);
  });

  it('prepends the built-ins when asked, without a second API call', async () => {
    const { client, calls } = fakeClient({ list: () => [{ roleName: 'auditor', actions: [] }] });
    const roles = await new AtlasUserProvider(client, 'p1').listRoles({ showBuiltin: true });

    expect(calls.filter((c) => c.method === 'LIST')).toHaveLength(1);
    expect(roles.at(-1)?.role).toBe('auditor');
    expect(roles.filter((r) => r.isBuiltin).length).toBeGreaterThan(0);
    expect(roles.map((r) => r.role)).toContain('readWrite');
  });
});

describe('AtlasUserProvider — updateUserProfile', () => {
  const args = { user: 'joe', db: 'admin' };

  it('sends only the fields the caller supplied', async () => {
    // A PATCH carrying a key the caller did not set would clear it on the Atlas side.
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').updateUserProfile({
      ...args,
      description: 'CI runner'
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'PATCH', body: { description: 'CI runner' } });
  });

  it('carries every profile field when every one is given', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').updateUserProfile({
      ...args,
      scopes: [{ name: 'cluster0', type: 'CLUSTER' }],
      description: 'CI runner',
      labels: [{ key: 'team', value: 'eng' }],
      deleteAfterDate: '2027-01-01T00:00:00Z'
    } as never);
    expect(calls[0]?.body).toEqual({
      scopes: [{ name: 'cluster0', type: 'CLUSTER' }],
      description: 'CI runner',
      labels: [{ key: 'team', value: 'eng' }],
      deleteAfterDate: '2027-01-01T00:00:00Z'
    });
  });

  it('sends an EMPTY value, which is how a field is cleared', async () => {
    // `undefined` means "leave it alone"; `[]` and `''` are edits and must reach Atlas.
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').updateUserProfile({
      ...args,
      scopes: [],
      description: ''
    } as never);
    expect(calls[0]?.body).toEqual({ scopes: [], description: '' });
  });

  it('makes no request at all when there is nothing to change', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').updateUserProfile(args as never);
    expect(calls).toEqual([]);
  });
});

describe('AtlasUserProvider — changePassword', () => {
  it('PATCHes the password for a SCRAM user', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').changePassword({
      user: 'joe',
      db: 'admin',
      password: 's3cret'
    });
    expect(calls[0]).toMatchObject({
      path: '/groups/p1/databaseUsers/admin/joe',
      method: 'PATCH',
      body: { password: 's3cret' }
    });
  });

  it('refuses an $external user, and says why, without calling Atlas', async () => {
    // x.509/AWS/LDAP/OIDC users have no password; sending one would be accepted by nothing and
    // the error Atlas returns explains less than this does.
    const { client, calls } = fakeClient({ request: () => ({}) });
    const error = await rejection(
      new AtlasUserProvider(client, 'p1').changePassword({
        user: 'CN=joe',
        db: '$external',
        password: 'x'
      })
    );
    expect(error.message).toContain('authenticate via x.509');
    expect(calls).toEqual([]);
  });
});

describe('AtlasUserProvider — role edits are full replacements', () => {
  it('preserves the current actions when replacing inherited roles', async () => {
    // The mirror of the privileges case above: PATCH replaces the whole role, so the half the
    // caller is not editing has to be read back and resent or it is silently dropped.
    const { client, calls } = fakeClient({
      request: (_path, opts) =>
        opts.method === undefined
          ? {
              roleName: 'auditor',
              actions: [{ action: 'FIND', resources: [] }],
              inheritedRoles: []
            }
          : {}
    });
    await new AtlasUserProvider(client, 'p1').setRoleInheritedRoles({
      role: 'auditor',
      db: 'admin',
      desiredRoles: [{ role: 'read', db: 'shop' }]
    });

    const patch = calls.find((c) => c.method === 'PATCH');
    expect(patch?.body).toEqual({
      actions: [{ action: 'FIND', resources: [] }],
      inheritedRoles: [{ role: 'read', db: 'shop' }]
    });
  });

  it('falls back to empty when the role it is editing has vanished', async () => {
    const { client, calls } = fakeClient({
      request: (_path, opts) => {
        if (opts.method === undefined) throw notFound();
        return {};
      }
    });
    await new AtlasUserProvider(client, 'p1').setRoleInheritedRoles({
      role: 'gone',
      db: 'admin',
      desiredRoles: []
    });
    expect(calls.find((c) => c.method === 'PATCH')?.body).toEqual({
      actions: [],
      inheritedRoles: []
    });
  });

  it('DELETEs a role by its encoded name', async () => {
    const { client, calls } = fakeClient({ request: () => ({}) });
    await new AtlasUserProvider(client, 'p1').dropRole({ role: 'my role', db: 'admin' });
    expect(calls[0]).toMatchObject({
      path: '/groups/p1/customDBRoles/roles/my%20role',
      method: 'DELETE'
    });
  });
});

describe('deriveAtlasCapability', () => {
  it('grants full management when the keys work', async () => {
    const capability = deriveAtlasCapability({
      ok: true,
      configured: true,
      projectId: 'p1',
      clusterName: 'cluster0'
    } as never);

    expect(capability).toMatchObject({
      isAtlas: true,
      serverType: 'atlas',
      mode: 'atlas-managed',
      canManageUsers: true,
      canManageRoles: true,
      canViewOtherUsers: true,
      atlasProjectId: 'p1',
      atlasClusterName: 'cluster0',
      authEnabled: true,
      connectedUser: null
    });
  });

  it('invites the user to connect keys when none are configured', async () => {
    const capability = deriveAtlasCapability({
      ok: false,
      configured: false,
      projectId: undefined
    } as never);

    expect(capability).toMatchObject({
      mode: 'atlas-readonly',
      canManageUsers: false,
      canManageRoles: false,
      canViewOtherUsers: false
    });
    expect(capability.message).toContain('Connect Atlas API keys');
  });

  it("reports the probe's own reason when keys ARE configured and failed", async () => {
    // Telling someone to connect keys they have already connected is the wrong message; the
    // probe knows whether they were rejected, expired or pointed at the wrong project.
    const capability = deriveAtlasCapability({
      ok: false,
      configured: true,
      projectId: 'p1',
      message: 'Atlas API key is not authorized for this project'
    } as never);

    expect(capability.message).toBe('Atlas API key is not authorized for this project');
    expect(capability).toMatchObject({ mode: 'atlas-readonly', atlasProjectId: 'p1' });
  });
});
