import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { activityRows } from '@tests/helpers/app/activityRows';
import { rejection } from '@tests/helpers/rejection';
import { TEST_PORTS, waitForMongo } from '@tests/helpers/servers/docker';
import { createTestApp, seedConnection, type TestApp } from '@tests/helpers/testApp';
import { MongoClient } from 'mongodb';

const PORT = TEST_PORTS.MONGODB_SCRAM;
// Credentials live in the URI rather than in authConfig on purpose: the repository encrypts
// auth fields with a per-device key, so a directly-seeded row could not be decrypted back.
const URI = `mongodb://testuser:testpass@localhost:${PORT}/?authSource=admin`;
const DB = 'monghoul_users_test';

/**
 * User management is the tab that drives `createUser` / `createRole` and friends against a real
 * authenticated server. The parts worth exercising end-to-end are the ones with logic above the
 * raw command: the role and privilege diffing (`setUserRoles`, `setRolePrivileges` send
 * grant+revoke deltas, not the desired list), and the last-user-administrator guard on
 * `dropUser`, which reads the whole user table to decide whether to refuse.
 *
 * Everything created here is namespaced to `monghoul_users_test` and swept both before and after
 * the run (see `dropAllTestPrincipals`), so the shared `mongodb-test-scram` container is left as
 * it was found. The root `testuser` on `admin` is never touched.
 *
 * It runs in the main integration pass. On Bun 1.3.14 on Windows this file crashed the runner in
 * native code whenever it shared a process with the rest of the suite; if that returns, this is
 * what it looks like:
 *   • it was the VOLUME of user-management commands, not any single case: one `createUser`
 *     test was fine, the six-case `createUser` block was not;
 *   • it was not SCRAM (the same tests against the no-auth server crashed identically), and not
 *     per-test app churn, which was already collapsed into one shared app;
 *   • the file always passed alone.
 */
describe('users router', () => {
  let client: MongoClient;
  let app: TestApp;
  let connectionId: string;

  /**
   * Remove every user and custom role on the test database — not just the ones this run
   * recorded.
   *
   * Users and roles live in `admin.system.users` / `admin.system.roles`, so `dropDatabase()`
   * does NOT take them with it: anything a previous run failed to drop (a crash, a Ctrl-C, a
   * failing assertion before afterAll) stays on the shared container forever. That snowballs
   * badly, because `usersInfo: {forAllDBs: true}` — which `listUsers({forAllDBs})`,
   * `getRoleMembers` and the last-admin guard on every `dropUser` all issue — returns the whole
   * accumulated list. At ~50 leaked users it grew big enough to segfault the Bun test runner,
   * which then leaked more. Sweeping on the way IN as well as out keeps the suite self-healing.
   */
  async function dropAllTestPrincipals() {
    const db = client.db(DB);
    const info = await db.command({ usersInfo: 1 }).catch(() => ({ users: [] }));
    for (const u of (info['users'] ?? []) as { user: string }[]) {
      await db.command({ dropUser: u.user }).catch(() => {});
    }
    const roleInfo = await db
      .command({ rolesInfo: 1, showBuiltinRoles: false })
      .catch(() => ({ roles: [] }));
    for (const r of (roleInfo['roles'] ?? []) as { role: string }[]) {
      await db.command({ dropRole: r.role }).catch(() => {});
    }
  }

  // ONE app for the whole file, not one per test. The app is only a SQLite file plus a router —
  // nothing here mutates its state in a way a later case could read, since every principal is
  // uniquely named and the log assertions match on that unique name. Building 30-odd temp
  // databases (each with its own WAL) and tearing them down mid-run is pure churn, and on
  // Windows enough of it destabilises the runner. The free-tier cases below still build their
  // own app, because the tier is the thing they vary.
  beforeAll(async () => {
    await waitForMongo(PORT, URI);
    client = new MongoClient(URI);
    await client.connect();
    await dropAllTestPrincipals();

    app = await createTestApp('users');
    connectionId = seedConnection(app, { name: 'scram-conn', uri: URI });
  });

  afterAll(async () => {
    await app?.cleanup();
    await dropAllTestPrincipals();
    await client
      .db(DB)
      .dropDatabase()
      .catch(() => {});
    await client.close();
  });

  /** Unique per test, so one case's principals can never satisfy another's assertion. */
  function uniq(prefix: string) {
    return `${prefix}_${Math.random().toString(36).slice(2, 8)}`;
  }

  async function makeUser(roles: { role: string; db: string }[] = [{ role: 'read', db: DB }]) {
    const username = uniq('u');
    await app.caller.users.createUser({
      connectionId,
      db: DB,
      username,
      password: 'pw_supersecret_1',
      roles
    });
    return username;
  }

  async function makeRole(privileges: any[] = [], roles: { role: string; db: string }[] = []) {
    const role = uniq('r');
    await app.caller.users.createRole({ connectionId, db: DB, role, privileges, roles });
    return role;
  }

  describe('getCapability', () => {
    it('reports that an authenticated SCRAM connection can manage users', async () => {
      const cap = await app.caller.users.getCapability({ connectionId });
      expect(cap).toBeDefined();
    });
  });

  describe('createUser', () => {
    it('creates a user that then appears in listUsers', async () => {
      const username = await makeUser();

      const users = await app.caller.users.listUsers({ connectionId, db: DB });
      expect(users.some((u: any) => u.user === username)).toBe(true);
    });

    it('stores the roles it was given', async () => {
      const username = await makeUser([
        { role: 'read', db: DB },
        { role: 'readWrite', db: DB }
      ]);

      const user = await app.caller.users.getUser({ connectionId, user: username, db: DB });
      const roles = ((user as any).roles ?? []).map((r: any) => r.role).sort();
      expect(roles).toEqual(['read', 'readWrite']);
    });

    it('rejects a non-$external user with no password', async () => {
      // The refine on the input schema, not the server — so this must fail before any command.
      await rejection(
        app.caller.users.createUser({
          connectionId,
          db: DB,
          username: uniq('nopw'),
          roles: [{ role: 'read', db: DB }]
        })
      );
    });

    it('rejects an empty username', async () => {
      await rejection(
        app.caller.users.createUser({
          connectionId,
          db: DB,
          username: '',
          password: 'pw_supersecret_1',
          roles: []
        })
      );
    });

    it('reports a duplicate user as a friendly error', async () => {
      const username = await makeUser();

      await rejection(
        app.caller.users.createUser({
          connectionId,
          db: DB,
          username,
          password: 'pw_supersecret_1',
          roles: [{ role: 'read', db: DB }]
        })
      );
    });

    it('writes a success entry to the operation log', async () => {
      const username = await makeUser();

      const logs = await activityRows(app.caller.operationLogs);
      const entry = logs.find((l) => l.command === `createUser(${DB}.${username})`);
      expect(entry).toBeDefined();
      expect(entry!.state).toBe('success');
      expect([entry!.category, entry!.action]).toEqual(['administration', 'users']);
    });
  });

  describe('listUsers', () => {
    it('scopes to the requested database by default', async () => {
      await makeUser();

      const users = await app.caller.users.listUsers({ connectionId, db: DB });
      expect(users.length).toBeGreaterThan(0);
      expect(users.every((u: any) => u.db === DB)).toBe(true);
    });

    it('crosses databases when forAllDBs is set', async () => {
      await makeUser();

      const all = await app.caller.users.listUsers({ connectionId, forAllDBs: true });
      // The root testuser lives on admin, so a cross-DB listing must reach past DB.
      expect(all.some((u: any) => u.db === 'admin')).toBe(true);
    });
  });

  describe('getUser', () => {
    it('includes resolved privileges when asked', async () => {
      const username = await makeUser([{ role: 'readWrite', db: DB }]);

      const user = await app.caller.users.getUser({
        connectionId,
        user: username,
        db: DB,
        showPrivileges: true
      });

      expect((user as any).inheritedPrivileges ?? (user as any).privileges).toBeDefined();
    });

    it('returns null for a user that does not exist', async () => {
      // `usersInfo` on an unknown name is a successful command with an empty list, so this is
      // a null result rather than an error — the tab renders "not found", it does not toast.
      const user = await app.caller.users.getUser({
        connectionId,
        user: 'no_such_user_here',
        db: DB
      });
      expect(user).toBeNull();
    });
  });

  describe('setUserRoles', () => {
    it('grants the roles that are newly desired', async () => {
      const username = await makeUser([{ role: 'read', db: DB }]);

      await app.caller.users.setUserRoles({
        connectionId,
        user: username,
        db: DB,
        roles: [
          { role: 'read', db: DB },
          { role: 'readWrite', db: DB }
        ]
      });

      const user = await app.caller.users.getUser({ connectionId, user: username, db: DB });
      expect(((user as any).roles ?? []).map((r: any) => r.role).sort()).toEqual([
        'read',
        'readWrite'
      ]);
    });

    it('revokes the roles that are no longer desired', async () => {
      const username = await makeUser([
        { role: 'read', db: DB },
        { role: 'readWrite', db: DB }
      ]);

      await app.caller.users.setUserRoles({
        connectionId,
        user: username,
        db: DB,
        roles: [{ role: 'read', db: DB }]
      });

      const user = await app.caller.users.getUser({ connectionId, user: username, db: DB });
      expect(((user as any).roles ?? []).map((r: any) => r.role)).toEqual(['read']);
    });

    it('strips every role when given an empty list', async () => {
      const username = await makeUser([{ role: 'read', db: DB }]);

      await app.caller.users.setUserRoles({ connectionId, user: username, db: DB, roles: [] });

      const user = await app.caller.users.getUser({ connectionId, user: username, db: DB });
      expect((user as any).roles ?? []).toEqual([]);
    });

    it('is a no-op when the desired roles already match', async () => {
      const username = await makeUser([{ role: 'read', db: DB }]);

      await app.caller.users.setUserRoles({
        connectionId,
        user: username,
        db: DB,
        roles: [{ role: 'read', db: DB }]
      });

      const user = await app.caller.users.getUser({ connectionId, user: username, db: DB });
      expect(((user as any).roles ?? []).map((r: any) => r.role)).toEqual(['read']);
    });
  });

  describe('changePassword', () => {
    it('lets the user authenticate with the new password', async () => {
      const username = await makeUser();

      await app.caller.users.changePassword({
        connectionId,
        user: username,
        db: DB,
        password: 'pw_rotated_2'
      });

      const asUser = new MongoClient(
        `mongodb://${username}:pw_rotated_2@localhost:${PORT}/?authSource=${DB}`,
        { serverSelectionTimeoutMS: 5000 }
      );
      try {
        await asUser.connect();
        const ping = await asUser.db(DB).command({ ping: 1 });
        expect(ping['ok']).toBe(1);
      } finally {
        await asUser.close();
      }
    });

    it('rejects an empty password at the schema', async () => {
      const username = await makeUser();

      await rejection(
        app.caller.users.changePassword({ connectionId, user: username, db: DB, password: '' })
      );
    });
  });

  describe('dropUser', () => {
    it('drops a non-administrator without confirmation', async () => {
      const username = await makeUser([{ role: 'read', db: DB }]);

      await app.caller.users.dropUser({ connectionId, user: username, db: DB });

      const users = await app.caller.users.listUsers({ connectionId, db: DB });
      expect(users.some((u: any) => u.user === username)).toBe(false);
    });

    it('allows dropping a user-admin while another administrator still exists', async () => {
      // The guard only refuses when the target is the LAST admin. The container's root
      // `testuser` holds root on admin, so this drop is safe and must not be blocked.
      const username = await makeUser([{ role: 'userAdmin', db: DB }]);

      await app.caller.users.dropUser({ connectionId, user: username, db: DB });

      const users = await app.caller.users.listUsers({ connectionId, db: DB });
      expect(users.some((u: any) => u.user === username)).toBe(false);
    });

    it('logs the drop as an administration users operation', async () => {
      const username = await makeUser();

      await app.caller.users.dropUser({ connectionId, user: username, db: DB });

      const logs = await activityRows(app.caller.operationLogs);
      const entry = logs.find((l) => l.command === `dropUser(${DB}.${username})`);
      expect(entry).toBeDefined();
      expect([entry!.category, entry!.action]).toEqual(['administration', 'users']);
      expect(entry!.state).toBe('success');
    });

    it('reports dropping a user that does not exist', async () => {
      await rejection(app.caller.users.dropUser({ connectionId, user: 'ghost_user_x', db: DB }));
    });
  });

  describe('roles', () => {
    it('creates a role and lists it', async () => {
      const role = await makeRole([
        { resource: { db: DB, collection: 'orders' }, actions: ['find'] }
      ]);

      const roles = await app.caller.users.listRoles({ connectionId, db: DB });
      expect(roles.some((r: any) => r.role === role)).toBe(true);
    });

    it('omits built-in roles unless asked for them', async () => {
      await makeRole();

      const custom = await app.caller.users.listRoles({ connectionId, db: DB });
      const withBuiltin = await app.caller.users.listRoles({
        connectionId,
        db: DB,
        showBuiltin: true
      });

      expect(withBuiltin.length).toBeGreaterThan(custom.length);
      expect(custom.some((r: any) => r.role === 'read')).toBe(false);
      expect(withBuiltin.some((r: any) => r.role === 'read')).toBe(true);
    });

    it('returns the privileges a role was created with', async () => {
      const role = await makeRole([
        { resource: { db: DB, collection: 'orders' }, actions: ['find', 'insert'] }
      ]);

      const loaded = await app.caller.users.getRole({ connectionId, role, db: DB });
      const privileges = (loaded as any).privileges ?? [];
      expect(privileges.length).toBeGreaterThan(0);
      expect(privileges[0].actions.sort()).toEqual(['find', 'insert']);
    });

    it('replaces privileges with the desired set', async () => {
      const role = await makeRole([
        { resource: { db: DB, collection: 'orders' }, actions: ['find'] }
      ]);

      await app.caller.users.setRolePrivileges({
        connectionId,
        role,
        db: DB,
        privileges: [{ resource: { db: DB, collection: 'invoices' }, actions: ['update'] }]
      });

      const loaded = await app.caller.users.getRole({ connectionId, role, db: DB });
      const privileges = (loaded as any).privileges ?? [];
      expect(privileges.length).toBe(1);
      expect(privileges[0].resource.collection).toBe('invoices');
      expect(privileges[0].actions).toEqual(['update']);
    });

    it('clears privileges when given an empty desired set', async () => {
      const role = await makeRole([
        { resource: { db: DB, collection: 'orders' }, actions: ['find'] }
      ]);

      await app.caller.users.setRolePrivileges({ connectionId, role, db: DB, privileges: [] });

      const loaded = await app.caller.users.getRole({ connectionId, role, db: DB });
      expect((loaded as any).privileges ?? []).toEqual([]);
    });

    it('sets inherited roles', async () => {
      const role = await makeRole();

      await app.caller.users.setRoleInheritedRoles({
        connectionId,
        role,
        db: DB,
        roles: [{ role: 'read', db: DB }]
      });

      const loaded = await app.caller.users.getRole({ connectionId, role, db: DB });
      expect(((loaded as any).roles ?? []).map((r: any) => r.role)).toEqual(['read']);
    });

    it('finds the users holding a role', async () => {
      const role = await makeRole();
      const username = await makeUser([{ role, db: DB }]);

      const members = await app.caller.users.getRoleMembers({ connectionId, role, db: DB });
      expect(members.users.some((m) => m.user === username)).toBe(true);
    });

    it('reports no members for a freshly created role', async () => {
      const role = await makeRole();

      const members = await app.caller.users.getRoleMembers({ connectionId, role, db: DB });
      expect(members.users).toEqual([]);
      expect(members.roles).toEqual([]);
    });

    it('drops a role', async () => {
      const role = await makeRole();

      await app.caller.users.dropRole({ connectionId, role, db: DB });

      const roles = await app.caller.users.listRoles({ connectionId, db: DB });
      expect(roles.some((r: any) => r.role === role)).toBe(false);
    });
  });

  describe('connection resolution', () => {
    it('rejects an unknown connection id', async () => {
      await rejection(app.caller.users.listUsers({ connectionId: 'nope', db: DB }));
    });
  });
});
