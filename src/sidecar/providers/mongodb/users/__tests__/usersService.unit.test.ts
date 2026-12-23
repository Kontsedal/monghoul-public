import { describe, expect, it } from 'bun:test';
import type { MongoPrivilege, RoleRef } from '@shared/types';
import type { ConnectionData } from '@sidecar/connections/connectionsModel';
import { AdminClients } from '@sidecar/providers/mongodb/client/adminClients';
import type { ClientFactory } from '@sidecar/providers/mongodb/client/mongoClientFactory';
import {
  __usersServiceTesting,
  UsersService,
  type WriteProgress
} from '@sidecar/providers/mongodb/users/usersService';
import { rejection } from '@tests/helpers/rejection';
import type { MongoClient } from 'mongodb';

/** The caller's signal; these cases never stop it. */
const SIGNAL = new AbortController().signal;

// Test doubles for untyped BSON.
type Any = any;

type CommandReply = (db: string, cmd: Any) => Any;

function makeFake(reply: CommandReply = () => ({ ok: 1 })) {
  const state = {
    calls: [] as Array<{ db: string; cmd: Any }>,
    closed: 0,
    connected: 0
  };
  const client = {
    connect: async () => {
      state.connected++;
    },
    db: (name: string) => ({
      command: async (cmd: Any) => {
        state.calls.push({ db: name, cmd });
        return reply(name, cmd);
      }
    })
  } as unknown as MongoClient;

  const factory: ClientFactory = {
    createClient: async () => client,
    closeClient: async () => {
      state.closed++;
    },
    // `usersService` opens clients; only the worker paths resolve a URI. Throwing rather than
    // returning a plausible value is what keeps this mock from answering a question it was
    // never asked.
    resolveUri: async () => {
      throw new Error('usersService does not resolve worker URIs');
    }
  };

  return { factory, state };
}

const conn = {
  id: 'c1',
  uri: 'mongodb://localhost:27017',
  name: 'local',
  authSource: 'admin'
} as ConnectionData;

const atlasConn = {
  id: 'c2',
  uri: 'mongodb+srv://user:pw@cluster0.abcde.mongodb.net/test',
  name: 'atlas'
} as ConnectionData;

describe('UsersService — createUser', () => {
  it('builds a createUser command on the identity db with object-form roles', async () => {
    const fake = makeFake();
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.createUser(conn, SIGNAL, {
      db: 'app',
      username: 'bob',
      password: 'secret',
      roles: [{ role: 'readWrite', db: 'app' }]
    });

    expect(fake.state.calls).toHaveLength(1);
    const { db, cmd } = fake.state.calls[0]!;
    expect(db).toBe('app');
    expect(cmd.createUser).toBe('bob');
    expect(cmd.pwd).toBe('secret');
    expect(cmd.roles).toEqual([{ role: 'readWrite', db: 'app' }]);
    // Never sends digestPassword — the default (server digest) is required for SCRAM-SHA-256.
    expect('digestPassword' in cmd).toBe(false);
    expect(fake.state.closed).toBe(1);
  });

  it('omits pwd for $external users', async () => {
    const fake = makeFake();
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.createUser(conn, SIGNAL, {
      db: '$external',
      username: 'CN=bob,OU=eng',
      password: 'ignored',
      roles: []
    });
    const { cmd } = fake.state.calls[0]!;
    expect('pwd' in cmd).toBe(false);
    expect(cmd.roles).toEqual([]);
  });
});

describe('UsersService — changePassword', () => {
  it('rejects $external users with BAD_REQUEST', async () => {
    const svc = new UsersService(new AdminClients(makeFake().factory, () => {}));
    const error = await rejection(
      svc.changePassword(conn, SIGNAL, { user: 'x', db: '$external', password: 'p' })
    );
    expect(error.message).toMatch(/external/i);
  });

  it('sends updateUser with pwd for a normal user', async () => {
    const fake = makeFake();
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.changePassword(conn, SIGNAL, { user: 'bob', db: 'app', password: 'newpw' });
    const { cmd } = fake.state.calls[0]!;
    expect(cmd.updateUser).toBe('bob');
    expect(cmd.pwd).toBe('newpw');
  });
});

describe('UsersService — setUserRoles (safe diff)', () => {
  it('grants added and revokes removed roles, never updateUser with roles', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo) {
        return {
          users: [
            {
              user: 'bob',
              db: 'app',
              roles: [
                { role: 'read', db: 'app' },
                { role: 'readWrite', db: 'app' }
              ]
            }
          ],
          ok: 1
        };
      }
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.setUserRoles(conn, SIGNAL, {
      user: 'bob',
      db: 'app',
      desiredRoles: [
        { role: 'read', db: 'app' },
        { role: 'dbAdmin', db: 'app' }
      ]
    });

    const grant = fake.state.calls.find((c) => c.cmd.grantRolesToUser);
    const revoke = fake.state.calls.find((c) => c.cmd.revokeRolesFromUser);
    expect(grant?.cmd.roles).toEqual([{ role: 'dbAdmin', db: 'app' }]);
    expect(revoke?.cmd.roles).toEqual([{ role: 'readWrite', db: 'app' }]);
    expect(fake.state.calls.some((c) => c.cmd.updateUser)).toBe(false);
  });

  it('issues no grant/revoke when the role set is unchanged', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo) {
        return { users: [{ user: 'bob', db: 'app', roles: [{ role: 'read', db: 'app' }] }], ok: 1 };
      }
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.setUserRoles(conn, SIGNAL, {
      user: 'bob',
      db: 'app',
      desiredRoles: [{ role: 'read', db: 'app' }]
    });
    expect(fake.state.calls.some((c) => c.cmd.grantRolesToUser || c.cmd.revokeRolesFromUser)).toBe(
      false
    );
  });
});

describe('UsersService — setRolePrivileges (action-level diff, exact resource)', () => {
  it('splits grants/revokes at the action level and revokes fully-removed resources', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.rolesInfo) {
        return {
          roles: [
            {
              role: 'r',
              db: 'app',
              isBuiltin: false,
              roles: [],
              privileges: [
                { resource: { db: 'app', collection: 'c1' }, actions: ['find', 'insert'] },
                { resource: { db: 'app', collection: 'c2' }, actions: ['find'] }
              ]
            }
          ],
          ok: 1
        };
      }
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.setRolePrivileges(conn, SIGNAL, {
      role: 'r',
      db: 'app',
      desiredPrivileges: [
        // c1: keep find, add update, drop insert
        { resource: { db: 'app', collection: 'c1' }, actions: ['find', 'update'] },
        // c3: brand new
        { resource: { db: 'app', collection: 'c3' }, actions: ['find'] }
        // c2: fully removed
      ]
    });

    const grant = fake.state.calls.find((c) => c.cmd.grantPrivilegesToRole);
    const revoke = fake.state.calls.find((c) => c.cmd.revokePrivilegesFromRole);
    expect(grant?.cmd.privileges).toEqual([
      { resource: { db: 'app', collection: 'c1' }, actions: ['update'] },
      { resource: { db: 'app', collection: 'c3' }, actions: ['find'] }
    ]);
    expect(revoke?.cmd.privileges).toEqual([
      { resource: { db: 'app', collection: 'c1' }, actions: ['insert'] },
      { resource: { db: 'app', collection: 'c2' }, actions: ['find'] }
    ]);
  });
});

describe('UsersService — listUsers / getUser form legality', () => {
  it('never sends showPrivileges on the all-users form', async () => {
    const fake = makeFake(() => ({ users: [], ok: 1 }));
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.listUsers(conn, SIGNAL, { forAllDBs: true });
    const { db, cmd } = fake.state.calls[0]!;
    expect(db).toBe('admin');
    expect(cmd.usersInfo).toEqual({ forAllDBs: true });
    expect('showPrivileges' in cmd).toBe(false);
    expect('showAuthenticationRestrictions' in cmd).toBe(false);
  });

  it('sends showPrivileges on the single-user form', async () => {
    const fake = makeFake(() => ({ users: [{ user: 'bob', db: 'app', roles: [] }], ok: 1 }));
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.getUser(conn, SIGNAL, { user: 'bob', db: 'app' });
    const { cmd } = fake.state.calls[0]!;
    expect(cmd.usersInfo).toEqual({ user: 'bob', db: 'app' });
    expect(cmd.showPrivileges).toBe(true);
  });
});

/**
 * `usersInfo` and `rolesInfo` promise no order, and MongoDB does not return the same one twice.
 * Without a sort, the Roles table would move every row to a new position each time Refresh is
 * pressed. The service sorts by `db` then by name, and these cases feed the command a
 * deliberately jumbled reply so the sort is what the assertion reads.
 */
describe('UsersService — a stable order for lists', () => {
  const jumbledRoles = [
    { role: 'readWrite', db: 'shop' },
    { role: 'root', db: 'admin' },
    { role: 'read', db: 'shop' },
    { role: 'dbAdmin', db: 'admin' }
  ];

  it('orders roles by database, then by role name', async () => {
    const fake = makeFake(() => ({ roles: jumbledRoles, ok: 1 }));
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const roles = await svc.listRoles(conn, SIGNAL, {});
    expect(roles.map((r) => `${r.db}.${r.role}`)).toEqual([
      'admin.dbAdmin',
      'admin.root',
      'shop.read',
      'shop.readWrite'
    ]);
  });

  it('orders users the same way — the same command promises the same nothing', async () => {
    const fake = makeFake(() => ({
      users: [
        { user: 'zoe', db: 'shop', roles: [] },
        { user: 'app_user', db: 'admin', roles: [] },
        { user: 'alice', db: 'shop', roles: [] }
      ],
      ok: 1
    }));
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const users = await svc.listUsers(conn, SIGNAL, {});
    expect(users.map((u) => `${u.db}.${u.user}`)).toEqual([
      'admin.app_user',
      'shop.alice',
      'shop.zoe'
    ]);
  });

  /**
   * Two calls, one jumbled reply each, and the same answer. Asserting one sorted list only says the
   * sort ran. Asserting two says the table cannot move under the pointer.
   */
  it('answers two refetches of one server identically', async () => {
    let call = 0;
    const fake = makeFake(() => {
      call += 1;
      // A different arbitrary order per call, which is what the server is entitled to do.
      return { roles: call === 1 ? jumbledRoles : [...jumbledRoles].reverse(), ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const first = await svc.listRoles(conn, SIGNAL, {});
    const second = await svc.listRoles(conn, SIGNAL, {});
    expect(second.map((r) => `${r.db}.${r.role}`)).toEqual(first.map((r) => `${r.db}.${r.role}`));
  });

  /**
   * The sort wraps the Atlas branch too. That provider answers from an HTTP list and makes no
   * ordering promise either, so sorting only the command result would leave every Atlas cluster
   * with the bug.
   */
  it('orders the Atlas provider’s answer as well', async () => {
    const svc = new UsersService(new AdminClients(makeFake(() => ({ ok: 1 })).factory, () => {}));
    const provider = {
      listRoles: async () => [
        { role: 'readWrite', db: 'shop' },
        { role: 'root', db: 'admin' }
      ],
      listUsers: async () => [
        { user: 'zoe', db: 'shop', roles: [] },
        { user: 'app_user', db: 'admin', roles: [] }
      ]
    };
    (svc as Any).resolveAtlasProvider = async () => provider;

    expect((await svc.listRoles(atlasConn, SIGNAL, {})).map((r) => `${r.db}.${r.role}`)).toEqual([
      'admin.root',
      'shop.readWrite'
    ]);
    expect((await svc.listUsers(atlasConn, SIGNAL, {})).map((u) => `${u.db}.${u.user}`)).toEqual([
      'admin.app_user',
      'shop.zoe'
    ]);
  });
});

describe('UsersService — probeCapability', () => {
  it('detects Atlas by host and returns atlas-readonly', async () => {
    const svc = new UsersService(new AdminClients(makeFake(() => ({ ok: 1 })).factory, () => {}));
    const cap = await svc.probeCapability(atlasConn, SIGNAL);
    expect(cap.mode).toBe('atlas-readonly');
    expect(cap.isAtlas).toBe(true);
    expect(cap.canManageUsers).toBe(false);
  });

  it('returns auth-disabled when no authenticated users', async () => {
    const fake = makeFake((_db, cmd) =>
      cmd.connectionStatus ? { authInfo: { authenticatedUsers: [] }, ok: 1 } : { ok: 1 }
    );
    const cap = await new UsersService(new AdminClients(fake.factory, () => {})).probeCapability(
      conn,
      SIGNAL
    );
    expect(cap.mode).toBe('auth-disabled');
    expect(cap.authEnabled).toBe(false);
    expect(cap.canManageUsers).toBe(true);
  });

  it('returns full when the user holds user-admin actions', async () => {
    const fake = makeFake((_db, cmd) =>
      cmd.connectionStatus
        ? {
            authInfo: {
              authenticatedUsers: [{ user: 'admin', db: 'admin' }],
              authenticatedUserPrivileges: [
                { resource: { db: '', collection: '' }, actions: ['createUser', 'viewUser'] }
              ]
            },
            ok: 1
          }
        : { ok: 1 }
    );
    const cap = await new UsersService(new AdminClients(fake.factory, () => {})).probeCapability(
      conn,
      SIGNAL
    );
    expect(cap.mode).toBe('full');
    expect(cap.canManageUsers).toBe(true);
    expect(cap.canViewOtherUsers).toBe(true);
  });

  it('returns self-only when the user lacks admin actions', async () => {
    const fake = makeFake((_db, cmd) =>
      cmd.connectionStatus
        ? {
            authInfo: {
              authenticatedUsers: [{ user: 'app', db: 'app' }],
              authenticatedUserPrivileges: [
                { resource: { db: 'app', collection: '' }, actions: ['find', 'insert'] }
              ]
            },
            ok: 1
          }
        : { ok: 1 }
    );
    const cap = await new UsersService(new AdminClients(fake.factory, () => {})).probeCapability(
      conn,
      SIGNAL
    );
    expect(cap.mode).toBe('self-only');
    expect(cap.canManageUsers).toBe(false);
  });
});

describe('UsersService — dropUser last-admin guard', () => {
  const soleAdminReply: CommandReply = (_db, cmd) => {
    if (cmd.usersInfo?.forAllDBs) {
      return {
        users: [{ user: 'root', db: 'admin', roles: [{ role: 'root', db: 'admin' }] }],
        ok: 1
      };
    }
    if (cmd.usersInfo?.user) {
      return {
        users: [{ user: 'root', db: 'admin', roles: [{ role: 'root', db: 'admin' }] }],
        ok: 1
      };
    }
    return { ok: 1 };
  };

  it('blocks dropping the last user-administrator', async () => {
    const svc = new UsersService(new AdminClients(makeFake(soleAdminReply).factory, () => {}));
    const error = await rejection(svc.dropUser(conn, SIGNAL, { user: 'root', db: 'admin' }));
    expect(error.message).toMatch(/last user-administrator/i);
  });

  it('proceeds when confirmed', async () => {
    const fake = makeFake(soleAdminReply);
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.dropUser(conn, SIGNAL, { user: 'root', db: 'admin', confirmLastUserAdmin: true });
    expect(fake.state.calls.some((c) => c.cmd.dropUser === 'root')).toBe(true);
  });

  /**
   * A guard that cannot run has to say so. If the reads sat in a `catch` that returned, then on an
   * account without `viewUser` the safeguard would be silently absent, and from outside
   * indistinguishable from a clean "this is not the last admin". Each arm asks for a confirmation
   * instead, and the drop does not happen until it gets one.
   */
  it('asks rather than proceeding when the target user cannot be read', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo) throw new Error('not authorized on admin to execute usersInfo');
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const error = await rejection(svc.dropUser(conn, SIGNAL, { user: 'root', db: 'admin' }));
    expect(error.message).toMatch(/Could not check whether/i);
    expect(error.message).toContain('not authorized');
    expect(fake.state.calls.some((c) => c.cmd.dropUser)).toBe(false);
  });

  it('asks when the target IS an admin and the other users cannot be listed', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo?.forAllDBs) throw new Error('not authorized to list all users');
      if (cmd.usersInfo?.user) {
        return {
          users: [{ user: 'root', db: 'admin', roles: [{ role: 'root', db: 'admin' }] }],
          ok: 1
        };
      }
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const error = await rejection(svc.dropUser(conn, SIGNAL, { user: 'root', db: 'admin' }));
    expect(error.message).toMatch(/could not be listed/i);
    expect(fake.state.calls.some((c) => c.cmd.dropUser)).toBe(false);
  });

  it('still drops a plainly non-administrator user without asking', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo?.user) {
        return { users: [{ user: 'app', db: 'app', roles: [{ role: 'read', db: 'app' }] }], ok: 1 };
      }
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    await svc.dropUser(conn, SIGNAL, { user: 'app', db: 'app' });
    expect(fake.state.calls.some((c) => c.cmd.dropUser === 'app')).toBe(true);
  });
});

describe('UsersService — lifecycle', () => {
  it('closes the client even when a command throws', async () => {
    const fake = makeFake(() => {
      throw new Error('boom');
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const error = await rejection(svc.listUsers(conn, SIGNAL, {}));
    expect(error.message).toContain('boom');
    expect(fake.state.closed).toBe(1);
  });
});

describe('pure helpers', () => {
  const { diffRoles, diffPrivileges, validateRoleScope, deriveCapability } = __usersServiceTesting;

  it('diffRoles computes grant/revoke sets', () => {
    const current: RoleRef[] = [
      { role: 'read', db: 'app' },
      { role: 'x', db: 'app' }
    ];
    const desired: RoleRef[] = [
      { role: 'read', db: 'app' },
      { role: 'y', db: 'admin' }
    ];
    const { toGrant, toRevoke } = diffRoles(current, desired);
    expect(toGrant).toEqual([{ role: 'y', db: 'admin' }]);
    expect(toRevoke).toEqual([{ role: 'x', db: 'app' }]);
  });

  it('diffPrivileges is empty when unchanged', () => {
    const p: MongoPrivilege[] = [{ resource: { db: 'app', collection: 'c' }, actions: ['find'] }];
    const { grants, revokes } = diffPrivileges(p, [
      { resource: { db: 'app', collection: 'c' }, actions: ['find'] }
    ]);
    expect(grants).toEqual([]);
    expect(revokes).toEqual([]);
  });

  it('validateRoleScope rejects cluster/cross-db privileges on a non-admin role', () => {
    expect(() =>
      validateRoleScope('app', {
        privileges: [{ resource: { cluster: true }, actions: ['shutdown'] }],
        roles: []
      })
    ).toThrow();
    expect(() =>
      validateRoleScope('app', {
        privileges: [{ resource: { db: 'other', collection: '' }, actions: ['find'] }],
        roles: []
      })
    ).toThrow();
    expect(() =>
      validateRoleScope('app', {
        privileges: [],
        roles: [{ role: 'readAnyDatabase', db: 'admin' }]
      })
    ).toThrow();
  });

  it('validateRoleScope allows same-db privileges and any admin-db role', () => {
    expect(() =>
      validateRoleScope('app', {
        privileges: [{ resource: { db: 'app', collection: 'c' }, actions: ['find'] }],
        roles: []
      })
    ).not.toThrow();
    expect(() =>
      validateRoleScope('admin', {
        privileges: [{ resource: { cluster: true }, actions: ['shutdown'] }],
        roles: []
      })
    ).not.toThrow();
  });

  it('deriveCapability detects Atlas from a mongodb+srv host', () => {
    const cap = deriveCapability('mongodb+srv://u:p@cluster0.abcde.mongodb.net/x', null);
    expect(cap.mode).toBe('atlas-readonly');
    expect(cap.isAtlas).toBe(true);
  });

  /**
   * `deriveCapability` must not match `/mongodb\.net/i` against the whole URI: a self-hosted server
   * whose URI merely contains the string would be forced into `atlas-readonly`, with user
   * management greyed out and no way to reach it. It shares `isAtlasHost`, so all three cases below
   * read as self-hosted.
   */
  it('deriveCapability does not read a lookalike URI as Atlas', () => {
    const connStatus = {
      authInfo: { authenticatedUsers: [{ user: 'admin', db: 'admin' }] },
      ok: 1
    };
    for (const uri of [
      'mongodb://localhost:27017/mongodb.net',
      'mongodb://localhost:27017/?appName=mongodb.net',
      'mongodb://mongodb.net.evil.example.com:27017/x'
    ]) {
      const cap = deriveCapability(uri, connStatus);
      expect({ uri, isAtlas: cap.isAtlas }).toEqual({ uri, isAtlas: false });
    }
  });

  it('deriveCapability still finds Atlas in a multi-host seed list', () => {
    // `new URL` answers `localhost` for a comma-separated authority, which is the whole reason
    // the fallback existed.
    const cap = deriveCapability(
      'mongodb://u:p@cluster0-shard-00-00.abcde.mongodb.net:27017,cluster0-shard-00-01.abcde.mongodb.net:27017/x',
      null
    );
    expect(cap.isAtlas).toBe(true);
  });
});

/**
 * The scope rule is MongoDB's, and it still applies when the cluster is managed. All three role
 * writes must validate before returning through their Atlas branch, or an out-of-scope request on
 * an Atlas connection reaches the Atlas API and comes back as its generic error rather than the
 * actionable one. There is no Atlas credential store on these services, so
 * `resolveAtlasProvider` returns null and the check has to be what refuses.
 */
describe('UsersService — role scope is checked before the Atlas hand-off', () => {
  it('refuses a cluster privilege on a non-admin role, on an Atlas connection', async () => {
    const svc = new UsersService(new AdminClients(makeFake().factory, () => {}));
    const error = await rejection(
      svc.createRole(atlasConn, SIGNAL, {
        db: 'app',
        role: 'r',
        privileges: [{ resource: { cluster: true }, actions: ['shutdown'] }],
        roles: []
      })
    );
    expect(error.message).toMatch(/cannot include a cluster-wide privilege/i);
  });

  it('refuses cross-db inheritance from setRoleInheritedRoles on an Atlas connection', async () => {
    const svc = new UsersService(new AdminClients(makeFake().factory, () => {}));
    const error = await rejection(
      svc.setRoleInheritedRoles(atlasConn, SIGNAL, {
        role: 'r',
        db: 'app',
        desiredRoles: [{ role: 'readAnyDatabase', db: 'admin' }]
      })
    );
    expect(error.message).toMatch(/admin-only role/i);
  });

  it('refuses a cross-db privilege from setRolePrivileges on an Atlas connection', async () => {
    const svc = new UsersService(new AdminClients(makeFake().factory, () => {}));
    const error = await rejection(
      svc.setRolePrivileges(atlasConn, SIGNAL, {
        role: 'r',
        db: 'app',
        desiredPrivileges: [{ resource: { db: 'other', collection: '' }, actions: ['find'] }]
      })
    );
    expect(error.message).toMatch(/a privilege on database "other"/i);
  });
});

describe('UsersService on the admin role', () => {
  it("a stopped caller's signal opens no client", async () => {
    const fake = makeFake();
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const controller = new AbortController();
    controller.abort(new Error('Operation cancelled'));
    const error = await rejection<Error>(
      svc.dropRole(conn, controller.signal, { role: 'reporting', db: 'app' })
    );
    expect(error.message).toBe('Operation cancelled');
    expect(fake.state.calls).toEqual([]);
  });
});

describe('UsersService stops', () => {
  it('marks the first write command as sent, so a failure from then on is reported as partly applied', async () => {
    const fake = makeFake((_db, cmd) => {
      if (cmd.usersInfo) return { users: [{ roles: [{ role: 'old', db: 'app' }] }], ok: 1 };
      if (cmd.grantRolesToUser) throw new Error('client closed');
      return { ok: 1 };
    });
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const progress: WriteProgress = {};
    await rejection(
      svc.setUserRoles(
        conn,
        SIGNAL,
        {
          user: 'bob',
          db: 'app',
          desiredRoles: [
            { role: 'old', db: 'app' },
            { role: 'new', db: 'app' }
          ]
        },
        progress
      )
    );
    // The grant went out (and failed): the change may be partly applied.
    expect(progress.writeSent).toBe(true);
    expect(fake.state.calls.map((c) => Object.keys(c.cmd)[0])).toEqual([
      'usersInfo',
      'grantRolesToUser'
    ]);
  });

  it('a stop during a command closes the admin client and ends the call', async () => {
    let release: () => void = () => {};
    const fake = makeFake(
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(new Error('client closed'));
        })
    );
    // The driver rejects a pending command when its client closes.
    const closeClient = fake.factory.closeClient;
    fake.factory.closeClient = async (client) => {
      release();
      await closeClient(client);
    };
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const controller = new AbortController();
    const drop = svc.dropRole(conn, controller.signal, { role: 'r', db: 'app' });
    await Bun.sleep(5);
    controller.abort(new Error('Operation cancelled'));
    await rejection(drop);
    expect(fake.state.closed).toBe(1);
  });
});

describe('UsersService checks and stops', () => {
  it('the Atlas path refuses a configuration an edit ended before any Admin API call', async () => {
    const fake = makeFake();
    let atlasCalls = 0;
    const svc = new UsersService(
      new AdminClients(fake.factory, () => {
        throw new Error('stale configuration');
      }),
      {
        credentialStore: {
          get: async () => ({
            authType: 'api-key',
            publicKey: 'p',
            privateKey: 'k',
            projectId: 'proj'
          })
        } as never,
        clientFactory: () => {
          atlasCalls++;
          return {} as never;
        }
      }
    );
    const error = await rejection<Error>(svc.listUsers(atlasConn, SIGNAL, {}));
    expect(error.message).toBe('stale configuration');
    expect(atlasCalls).toBe(0);
  });

  it('a stop during the capability probe reaches the caller, not a degraded capability', async () => {
    let release: () => void = () => {};
    const fake = makeFake(
      () =>
        new Promise((_resolve, reject) => {
          release = () => reject(new Error('client closed'));
        })
    );
    const closeClient = fake.factory.closeClient;
    fake.factory.closeClient = async (client) => {
      release();
      await closeClient(client);
    };
    const svc = new UsersService(new AdminClients(fake.factory, () => {}));
    const controller = new AbortController();
    const probe = svc.probeCapability(conn, controller.signal);
    await Bun.sleep(5);
    controller.abort(new Error('Operation cancelled'));
    expect(await rejection(probe)).toBeTruthy();
  });
});
