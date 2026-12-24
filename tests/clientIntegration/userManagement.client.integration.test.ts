/**
 * User management.
 *
 * The whole thing runs against `mongodb-plain`, whose lack of auth puts the capability in
 * **`auth-disabled`** mode: everything is listable and writable, which is the mode a
 * local-development user is actually in.
 *
 * **S** for the three subscriptions and every write (users and roles really are created and
 * dropped in MongoDB), **C** for the two destructive confirms, **P** for the five modals the
 * toolbar opens, and **F** two ways: a `listUsers` that rejects, which is the only way to see
 * the error banner, and a `listRoles` HELD open, which is the only way to see the loading one.
 *
 * Four mechanics worth knowing before adding cases here:
 *
 *  1. **The tab record is gated on `hasBeenActive`**, latched by `setActive(true)` (the bridge
 *     pushes it). Until then there is no connection id, so the capability query is disabled and
 *     every list is empty, which is what the first case checks before latching it.
 *  2. **The roles subscription is gated on the VIEW.** Nothing is fetched until
 *     `setActiveView('roles')`, so a roles assertion that skips it waits forever.
 *  3. **A member with no connection id is a real state, and the last describe holds one.**
 *     Every write here opens with `if (!id) return`, and the only honest way to reach that arm
 *     is a tab whose RECORD has not arrived, which needs a second root (`initialActive` is peeked
 *     off the shell at construction, so a tab this root created active can never seed `false`).
 *     What the toolbar can actually PRESS in that state is one button; the case says which, and
 *     which of the guards are therefore defensive.
 *  4. **The roles cache entry is cold exactly once, and not only for this tab.** The user
 *     editor subscribes to the same `[connectionId, true]` key, so opening it warms the entry
 *     for everything after, which is why the loading-arm pin is a describe of its own, placed
 *     above `users`, and HOLDS the call rather than racing it.
 *
 * Needs `mongodb-plain` (docker/docker-compose.test.yml, 27025) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { userManagementController } from '@renderer/features/userManagement/userManagement.controller';
import { createAppRoot } from '@renderer/root';
import type { MongoRole, MongoUser } from '@shared/types';
import { arrangeConnection, type ConnectedCollection } from '@tests/clientIntegration/arrange';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { installModalCatalog, resetModalCatalog } from '@tests/clientIntegration/modalCatalog';
import { MONGO_URI, type SeededCollection, seedDatabase } from '@tests/clientIntegration/mongo';
import { sweepPrincipals } from '@tests/clientIntegration/sweepPrincipals';
import { createTestTrpcClient, createTrpcFaults } from '@tests/clientIntegration/testTrpcClient';
import { createFakeDeps } from '@tests/helpers/client/fakeDeps';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type UserManagementApi = CtrlApi<typeof userManagementController>;

const COLLECTION = 'orders';
const LABEL = 'user-management';
/**
 * MongoDB users and roles live in `admin.system.users`, which `dropDatabase()` does NOT touch —
 * so a previous run's rows survive the fixture. Unique names per run keep the file idempotent.
 */
const RUN = String(Date.now()).slice(-6);
const READER = `alpha_reader_${RUN}`;
const WRITER = `beta_writer_${RUN}`;
const ADMIN = `the_admin_${RUN}`;
const CUSTOM_ROLE = `orders_reader_${RUN}`;
/** The user the cold-root list case waits for. A fresh server holds no user of its own. */
const COLD_READER = `cold_reader_${RUN}`;

let fixture: SeededCollection;
let harness: IntegrationHarness;
let target: ConnectedCollection;
let tabId: string;
let api: UserManagementApi;

async function withMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(MONGO_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** The users MongoDB itself reports for the fixture database. */
async function mongoUsers(): Promise<string[]> {
  return await withMongo(async (client) => {
    const info = (await client.db(fixture.dbName).command({ usersInfo: 1 })) as {
      users: { user: string }[];
    };
    return info.users.map((user) => user.user);
  });
}

/** The custom roles MongoDB reports for the fixture database. */
async function mongoRoles(): Promise<string[]> {
  return await withMongo(async (client) => {
    const info = (await client.db(fixture.dbName).command({ rolesInfo: 1 })) as {
      roles: { role: string }[];
    };
    return info.roles.map((entry) => entry.role);
  });
}

/** Create a user through the app's own procedure, the way the editor modal does. */
async function createUser(username: string, roles = [{ role: 'read', db: fixture.dbName }]) {
  await harness.trpc.users.createUser.mutate({
    connectionId: target.connectionId,
    db: fixture.dbName,
    username,
    password: 'hunter2hunter2',
    roles
  });
}

function user(name: string): MongoUser {
  const found = api.users.peek().find((entry) => entry.user === name);
  if (!found) throw new Error(`no user ${name} in ${api.users.peek().map((u) => u.user)}`);
  return found;
}

/** The tab's member, whichever root owns it — the last describe builds a second one. */
function userManagementMember(
  root: ReturnType<typeof createAppRoot>,
  id: string
): UserManagementApi {
  const member = root.api.tabs.get(id);
  if (!member || !('cap' in member)) throw new Error(`tab ${id} is not a user-management member`);
  return member as unknown as UserManagementApi;
}

/**
 * Every principal this file makes, by stable prefix. `sweepPrincipals` matches
 * `<prefix>_<digits>`, so a run stamp is not needed here — and must not be, since the
 * point is to catch the stamps EARLIER runs left behind.
 */
const PRINCIPAL_PREFIXES = [
  'alpha_reader',
  'beta_writer',
  'the_admin',
  'orders_reader',
  'cold_reader'
];

/** The fixture db is stamped, so the sweep has to cover `admin` too — that is where the rows live. */
const sweep = () =>
  withMongo((client) =>
    sweepPrincipals(client, { dbs: ['admin', fixture.dbName], prefixes: PRINCIPAL_PREFIXES })
  );

beforeAll(async () => {
  fixture = await seedDatabase('usermgmt', { [COLLECTION]: [{ _id: 'o1' }] });
  await sweep();
  await installModalCatalog();
  harness = await createIntegrationHarness();
  target = await arrangeConnection(harness, {
    label: LABEL,
    dbName: fixture.dbName,
    collectionName: COLLECTION
  });
  const tab = await harness.trpc.tab.addUserManagement.mutate({
    connectionId: target.connectionId,
    title: `Users: ${LABEL}`
  });
  tabId = tab.id;
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => item.key === tabId), {
    label: 'the user-management tab'
  });
  api = userManagementMember(harness.root, tabId);
}, 240_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
  harness.fakes.modals.opened.length = 0;
  harness.fakes.confirm.answer = true;
  harness.fakes.confirm.asked.length = 0;
});

afterAll(async () => {
  resetModalCatalog();
  await harness?.dispose();
  await stopSharedSidecar();
  // Before the drop: `dropDatabase()` does not remove the principals scoped to it.
  await sweep();
  await fixture?.drop();
});

describe('the capability the server reports', () => {
  it('reports what a server without auth allows', async () => {
    // The tab was created active, so `hasBeenActive` is already latched and the capability query
    // is enabled — `setActive(true)` is idempotent, which is what the bridge relies on.
    api.setActive(true);
    await waitFor(() => api.cap.peek().loading === false, { label: 'the capability' });

    // `mongodb-plain` runs without auth, which is its own mode: everything is permitted and the
    // view carries a banner saying so.
    expect(api.cap.peek().mode).toBe('auth-disabled');
    expect(api.cap.peek().authEnabled).toBe(false);
    expect(api.cap.peek().canList).toBe(true);
    expect(api.cap.peek().canCreateUser).toBe(true);
    expect(api.cap.peek().canManageRoles).toBe(true);
    expect(api.cap.peek().readOnly).toBe(false);
    expect(api.cap.peek().banner?.message).toBeTruthy();
    expect(api.title.peek()).toBe(`Users: ${LABEL}`);
    expect(api.isError.peek()).toBe(false);
    expect(api.errorMessage.peek()).toBeNull();
  }, 90_000);
});

/**
 * **This describe runs before `users`, and the position is load-bearing.** The roles entry is
 * this root's, keyed `[connectionId, true]`, and the user editor SHARES it
 * (`userModal.controller.ts:56`) — so the first `openCreateUser()` below warms it, and every
 * roles read after that is a background refetch, which reports no loading at all. The one COLD
 * roles fetch THIS ROOT gets is the one held here (trap 27), and the baseline assertion is
 * what makes a case inserted above this one fail loudly rather than quietly turning the pin
 * green for the wrong reason.
 */
describe('the roles read, while it is still in flight', () => {
  it('carries the loading flag on the roles view until the read lands', async () => {
    await waitFor(() => api.isLoading.peek() === false, { label: 'the tree settled' });
    expect(harness.faults.observed.filter((op) => op.path === 'users.listRoles')).toHaveLength(0);

    // `holdNext` parks the call at the link so the window can be asserted in. Without it this
    // arm is unreachable by construction: olas reports `isLoading` only on the FIRST pending
    // fetch, one round trip against a local sidecar closes in single-digit milliseconds, and
    // `waitFor` polls at 20 — the filed reason this branch had never been driven.
    const hold = harness.faults.holdNext('users.listRoles');
    api.setActiveView('roles');

    await waitFor(() => api.isLoading.peek() === true, { label: 'the roles read in flight' });
    // Attributable to the roles term alone: the whole computed was false a moment ago, so
    // neither the record nor the capability moved, and the users term is switched off by the
    // very view change that switched the roles one on.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(api.isLoading.peek()).toBe(true);
    expect(api.roles.peek()).toEqual([]);
    expect(api.isError.peek()).toBe(false);

    hold.release();
    await hold.settled;

    // A hold delays a call, it never answers one — so these are the server's own roles, and
    // the flag drops because the read finished rather than because the test said so.
    await waitFor(() => api.roles.peek().length > 0, { label: 'the released roles list' });
    expect(api.roles.peek().map((entry) => entry.role)).toContain('readWrite');
    expect(api.isLoading.peek()).toBe(false);

    api.setActiveView('users');
  }, 90_000);
});

/**
 * The other two loading terms, which need a COLD root rather than a cleverer hold.
 *
 * `capabilitySub.isLoading` and `activeUsersIsLoading` are warmed by this file's `beforeAll`
 * (the tab is created active, so both queries fire before the first case), olas reports
 * `isLoading` only on the FIRST pending fetch, and a held refetch of a warm entry never sets it.
 *
 * **But a query cache is per ROOT, not per module.** `createAppRoot` calls `createRoot`, and each
 * `createRoot` binds its own `QueryClient` with its own entry map (`olas-core/src/query/define.ts`:
 * the module-level `Query` value holds a SET of clients, and `peek` iterating all of them is what
 * makes the cache look global). So a second root over the same sidecar has both entries cold,
 * and the hold can be armed before it is even built. The last describe in this file already
 * hand-builds such a root for a different reason; this reuses the recipe.
 *
 * Two roots' worth of setup per case, so they are cases rather than a `beforeEach`.
 */
describe('the reads a freshly opened window has not made yet', () => {
  /** A second root over this file's sidecar, with `path` parked before anything can call it. */
  async function coldRoot(path: string) {
    const faults = createTrpcFaults();
    const hold = faults.holdNext(path);
    const trpc = createTestTrpcClient(harness.sidecar.url, harness.sidecar.token, faults);
    const fakes = createFakeDeps();
    const root = createAppRoot({ ...fakes.deps, trpc });
    root.api.ensureServerPush();
    await waitFor(() => root.api.tabs.items.peek().some((item) => item.key === tabId), {
      label: `the member on the cold root (${path})`
    });
    const member = userManagementMember(root, tabId);
    member.setActive(true);
    return { root, faults, hold, member };
  }

  it('carries the loading flag while the capability read is still in flight', async () => {
    const cold = await coldRoot('users.getCapability');
    try {
      // The record has to have LANDED before the flag is attributable: `tabSub.isLoading` is
      // the first term of the same OR, and it is the one this root pays on boot.
      await waitFor(() => cold.member.tab.peek()?.id === tabId, { label: 'the record' });
      await waitFor(() => cold.faults.observed.some((op) => op.path === 'users.getCapability'), {
        label: 'the capability read'
      });

      await waitFor(() => cold.member.isLoading.peek() === true, {
        label: 'the capability in flight'
      });
      // Attributable to the capability term. The users terms are switched off by the very
      // thing being held: `usersListSub` is `enabled` on `cap.canList`, which `capability.ts`
      // reports false while the capability has not answered, and the `selfUserSub` fallback
      // is keyed on `connectedUser`, which comes off the same unanswered read. So this state
      // is exactly one pending fetch, and the settle-and-recheck says it is not a blip.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(cold.member.isLoading.peek()).toBe(true);
      expect(cold.member.cap.peek().loading).toBe(true);
      expect(cold.member.cap.peek().canList).toBe(false);
      expect(cold.member.users.peek()).toEqual([]);
      expect(cold.member.isError.peek()).toBe(false);

      // A hold delays a call, it never answers one — so the flag drops because the sidecar
      // replied, not because the test said so.
      cold.hold.release();
      await cold.hold.settled;
      await waitFor(() => cold.member.cap.peek().loading === false, {
        label: 'the released capability'
      });
      expect(cold.member.cap.peek().mode).toBe('auth-disabled');
    } finally {
      cold.root.dispose();
    }
  }, 90_000);

  it('carries the loading flag while the users list is still in flight', async () => {
    // The list is every user on the server, and a fresh one has none: CI's container held no
    // user when this case ran, so "the list is not empty" never became true there and passed
    // here only on users earlier runs had left (2026-10-02). The case makes its own.
    await createUser(COLD_READER);
    // `users.listUsers` is parked before the root exists, because it is issued the instant the
    // capability lands — there is no window between the two to arm a hold in.
    const cold = await coldRoot('users.listUsers');
    try {
      await waitFor(() => cold.member.cap.peek().loading === false, {
        label: 'the capability (not held here)'
      });
      expect(cold.member.cap.peek().canList).toBe(true);
      await waitFor(() => cold.faults.observed.some((op) => op.path === 'users.listUsers'), {
        label: 'the users read'
      });

      await waitFor(() => cold.member.isLoading.peek() === true, { label: 'the list in flight' });
      // Attributable to `activeUsersIsLoading`'s `usersListSub` arm: the capability has
      // answered (asserted above, so that term is false), the record landed before it, and
      // the view is `users` so the roles term is switched off.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(cold.member.isLoading.peek()).toBe(true);
      expect(cold.member.users.peek()).toEqual([]);
      expect(cold.member.isError.peek()).toBe(false);

      cold.hold.release();
      await cold.hold.settled;
      await waitFor(() => cold.member.users.peek().some((entry) => entry.user === COLD_READER), {
        label: 'the released list'
      });
      expect(cold.member.isLoading.peek()).toBe(false);
    } finally {
      cold.root.dispose();
    }
  }, 90_000);
});

describe('users', () => {
  it('lists the real users and filters them three ways', async () => {
    await createUser(READER);
    await createUser(WRITER, [{ role: 'readWrite', db: fixture.dbName }]);
    api.refetch();

    await waitFor(() => api.users.peek().some((entry) => entry.user === WRITER), {
      label: 'the user list'
    });
    // `contains`, not `equals`: users live in `admin.system.users`, which `dropDatabase()` does
    // not touch — so a previous run's rows are still here, which is also why every name in this
    // file carries a run suffix.
    expect(api.users.peek().map((entry) => entry.user)).toContain(READER);
    expect(api.users.peek().map((entry) => entry.user)).toContain(WRITER);
    expect(api.isLoading.peek()).toBe(false);

    // The search matches the username…
    api.setUserSearch(READER);
    expect(api.users.peek().map((entry) => entry.user)).toEqual([READER]);
    // …the database…
    api.setUserSearch(fixture.dbName.slice(0, 10));
    expect(api.users.peek().length).toBeGreaterThanOrEqual(2);
    // …and a role name, which is the one a reader does not expect.
    api.setUserSearch('readWrite');
    expect(api.users.peek().map((entry) => entry.user)).toContain(WRITER);
    expect(api.users.peek().map((entry) => entry.user)).not.toContain(READER);
    api.setUserSearch('   ');
    expect(api.users.peek().length).toBeGreaterThanOrEqual(2);
    api.setUserSearch('');
  }, 90_000);

  it('opens the editor for a create, an edit and a password change', async () => {
    api.openCreateUser();
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'user-editor',
      props: { mode: 'create', connectionId: target.connectionId, connectionName: LABEL }
    });

    const target_user = user(READER);
    api.openEditUser(target_user);
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'user-editor',
      props: { mode: 'edit' }
    });
    api.openChangePassword(target_user);
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'user-editor',
      props: { mode: 'password' }
    });

    // The Atlas path is the same shape — a registry open with the connection's identity.
    api.openConnectAtlas();
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'atlas-api-keys',
      props: { connectionId: target.connectionId }
    });
  }, 60_000);

  it('deletes a user after asking, and honours a no', async () => {
    const doomed = user(WRITER);

    harness.fakes.confirm.answer = false;
    await api.confirmDeleteUser(doomed);
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Delete user',
      variant: 'danger'
    });
    // Not a user administrator, so no extra warning.
    expect(harness.fakes.confirm.asked.at(-1)?.details).toBeUndefined();
    expect(await mongoUsers()).toContain(WRITER);

    harness.fakes.confirm.answer = true;
    await api.confirmDeleteUser(doomed);
    expect(harness.fakes.toasts.at(-1)).toMatchObject({
      level: 'success',
      message: `User "${doomed._id}" deleted`
    });
    // Gone from MongoDB, and gone from the list without a manual refetch.
    expect(await mongoUsers()).not.toContain(WRITER);
    await waitFor(() => !api.users.peek().some((entry) => entry.user === WRITER), {
      label: 'the user gone from the list'
    });
  }, 90_000);

  it('warns before deleting the last user administrator', async () => {
    await createUser(ADMIN, [{ role: 'userAdmin', db: fixture.dbName }]);
    api.refetch();
    await waitFor(() => api.users.peek().some((entry) => entry.user === ADMIN), {
      label: 'the admin user'
    });

    const admin = user(ADMIN);
    // The only user-administrator in the list, which the controller counts itself.
    expect(api.isSoleAdmin(admin)).toBe(true);
    expect(api.isSoleAdmin(user(READER))).toBe(false);

    harness.fakes.confirm.answer = false;
    await api.confirmDeleteUser(admin);
    expect(harness.fakes.confirm.asked.at(-1)?.details).toContain('last user-administrator');

    // …and the write carries the same fact, which is what makes the sidecar allow it.
    harness.fakes.confirm.answer = true;
    await api.confirmDeleteUser(admin);
    await waitFor(() => !api.users.peek().some((entry) => entry.user === ADMIN), {
      label: 'the admin gone'
    });
  }, 90_000);
});

describe('roles', () => {
  it('fetches nothing until the roles view is asked for, then lists and filters', async () => {
    const before = harness.faults.observed.filter((op) => op.path === 'users.listRoles').length;
    expect(api.activeView.peek()).toBe('users');
    expect(api.roles.peek()).toEqual([]);
    expect(harness.faults.observed.filter((op) => op.path === 'users.listRoles').length).toBe(
      before
    );

    api.setActiveView('roles');
    await waitFor(() => api.roles.peek().length > 0, { label: 'the roles list' });
    // The subscription asks for the ADMIN database with built-ins included, which is what a
    // no-auth server has to offer.
    expect(api.roles.peek().map((entry) => entry.role)).toContain('readWrite');
    expect(api.roles.peek().every((entry) => entry.db === 'admin')).toBe(true);

    api.setRoleSearch('readwrite');
    // A substring match, so `readWriteAnyDatabase` comes along — which is the behaviour, not a
    // bug: the box filters rather than selects.
    expect(api.roles.peek().map((entry) => entry.role)).toContain('readWrite');
    expect(api.roles.peek().every((entry) => entry.role.toLowerCase().includes('readwrite'))).toBe(
      true
    );
    api.setRoleSearch('admin');
    // The search matches the DATABASE too, so every row survives this one.
    expect(api.roles.peek().length).toBeGreaterThan(1);
    api.setRoleSearch('no-such-role');
    expect(api.roles.peek()).toEqual([]);
    api.setRoleSearch('');
  }, 90_000);

  it('opens the role editor, and deletes a custom role after asking', async () => {
    api.setActiveView('roles');
    api.openCreateRole();
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'role-editor',
      props: { mode: 'create' }
    });

    // A real custom role, created through the app's own procedure.
    await harness.trpc.users.createRole.mutate({
      connectionId: target.connectionId,
      db: fixture.dbName,
      role: CUSTOM_ROLE,
      privileges: [{ resource: { db: fixture.dbName, collection: COLLECTION }, actions: ['find'] }],
      roles: []
    });
    const custom: MongoRole = {
      role: CUSTOM_ROLE,
      db: fixture.dbName,
      isBuiltin: false,
      roles: [],
      inheritedRoles: [],
      privileges: [],
      inheritedPrivileges: []
    };

    api.openEditRole(custom);
    expect(harness.fakes.modals.opened.at(-1)).toMatchObject({
      id: 'role-editor',
      props: { mode: 'edit', role: { role: CUSTOM_ROLE, db: fixture.dbName } }
    });

    harness.fakes.confirm.answer = false;
    await api.confirmDeleteRole(custom);
    expect(harness.fakes.confirm.asked.at(-1)).toMatchObject({
      title: 'Delete role',
      variant: 'danger'
    });
    expect(harness.fakes.confirm.asked.at(-1)?.details).toContain('revoked');
    expect(await mongoRoles()).toContain(CUSTOM_ROLE);

    harness.fakes.confirm.answer = true;
    await api.confirmDeleteRole(custom);
    expect(await mongoRoles()).not.toContain(CUSTOM_ROLE);
  }, 90_000);
});

describe('when the server will not answer', () => {
  it('shows the read error on the view that owns it', async () => {
    api.setActiveView('users');
    // F: a `listUsers` that rejects. A real condition would need auth this server does not have,
    // and the branch is the whole error banner — `isError` plus the coalesced message.
    harness.faults.failAlways('users.listUsers', new Error('not authorized on admin'));
    api.refetch();

    await waitFor(() => api.isError.peek() === true, { label: 'the error state' });
    expect(api.errorMessage.peek()).toContain('not authorized');

    harness.faults.clear();
    api.refetch();
    await waitFor(() => api.isError.peek() === false, { label: 'the error clearing' });
    expect(api.errorMessage.peek()).toBeNull();
  }, 90_000);

  it('shows a roles read error on the roles view, and nowhere else', async () => {
    api.setActiveView('roles');
    await waitFor(() => api.roles.peek().length > 0, { label: 'the roles list' });

    // F on the OTHER read. The error surface is per view — `isError`'s third term and the
    // `??` chain's roles ternary — so the same failed subscription is a banner on Roles and
    // nothing at all on Users. Driving `refetch()` from the roles view is also the only way
    // to reach the `activeView === 'roles'` arm of `refetch` and its own `.catch`.
    harness.faults.failAlways('users.listRoles', new Error('not authorized to execute rolesInfo'));
    api.refetch();

    await waitFor(() => api.isError.peek() === true, { label: 'the roles error state' });
    expect(api.errorMessage.peek()).toContain('rolesInfo');

    // The Users view does not own it: same failed subscription, no banner, no message.
    api.setActiveView('users');
    expect(api.isError.peek()).toBe(false);
    expect(api.errorMessage.peek()).toBeNull();

    api.setActiveView('roles');
    expect(api.isError.peek()).toBe(true);

    harness.faults.clear();
    api.refetch();
    await waitFor(() => api.isError.peek() === false, { label: 'the roles error clearing' });
    expect(api.errorMessage.peek()).toBeNull();
    api.setActiveView('users');
  }, 90_000);

  it('survives a refresh that rejects in all three directions', async () => {
    api.setActiveView('roles');
    await waitFor(() => api.roles.peek().length > 0, { label: 'the roles list' });
    // Trap 31: the observation log is the FILE's, so a call count needs a baseline.
    const before = harness.faults.observed.length;

    harness.faults.failAlways('users.getCapability', new Error('capability probe failed'));
    harness.faults.failAlways('users.listUsers', new Error('listUsers failed'));
    harness.faults.failAlways('users.listRoles', new Error('listRoles failed'));

    // Every `refetch()` in the command rejects — olas's rejects where react-query's swallowed
    // it — and the three `.catch(() => {})`s are the whole reason Refresh is not a
    // crash. `refetch` returns void, so "did not throw" is the assertion the command makes.
    expect(() => api.refetch()).not.toThrow();

    await waitFor(() => api.isError.peek() === true, { label: 'the failed refresh' });
    // The `??` chain's order, with all three armed: the capability error wins.
    expect(api.errorMessage.peek()).toContain('capability probe failed');
    expect(harness.faults.observed.length).toBeGreaterThan(before);

    harness.faults.clear();
    api.refetch();
    await waitFor(() => api.isError.peek() === false, { label: 'the recovery' });
    expect(api.errorMessage.peek()).toBeNull();
    api.setActiveView('users');
  }, 90_000);
});

/**
 * Last on purpose: it backgrounds the tab, which PARKS the member every case above drives
 * (trap 45's family — the panel has one active slot, and a tab added later takes it).
 */
describe('a tab whose record has not arrived', () => {
  it('holds every write behind the connection id, and refreshes into thin air', async () => {
    // Take the row shapes while the loaded member still has them: this case ends with the
    // user-management tab in the background, where the list is empty by construction.
    const someone = user(READER);
    const someRole: MongoRole = {
      role: 'read',
      db: fixture.dbName,
      isBuiltin: true,
      roles: [],
      inheritedRoles: [],
      privileges: [],
      inheritedPrivileges: []
    };

    // A tab added later takes the panel's active slot, which is what makes the next root seed
    // this member's latch `false` (`tabCollection.ts:36-43` peeks the shell at construction,
    // so a tab THIS root created active can never produce the seed).
    const filler = await harness.trpc.tab.addMarkdown.mutate({
      title: 'notes',
      content: '# whatever is in front'
    });
    await waitFor(() => harness.root.api.tabs.items.peek().some((item) => item.key === filler.id), {
      label: 'the filler tab'
    });

    // The second root is hand-built over this harness's sidecar. Everything else is the
    // harness's own construction, verbatim.
    const faults2 = createTrpcFaults();
    const trpc2 = createTestTrpcClient(harness.sidecar.url, harness.sidecar.token, faults2);
    const fakes2 = createFakeDeps();
    const root2 = createAppRoot({ ...fakes2.deps, trpc: trpc2 });
    root2.api.ensureServerPush();
    try {
      await waitFor(() => root2.api.tabs.items.peek().some((item) => item.key === tabId), {
        label: 'the restored member'
      });
      const parked = userManagementMember(root2, tabId);

      // Never shown, so the record is not even asked for: no id, no capability, no lists —
      // and the title falls back to the constant rather than to the row's.
      expect(parked.tab.peek()).toBeUndefined();
      expect(parked.connectionId.peek()).toBeUndefined();
      expect(parked.title.peek()).toBe('User Management');
      expect(parked.cap.peek().loading).toBe(true);
      expect(parked.users.peek()).toEqual([]);
      expect(parked.roles.peek()).toEqual([]);

      // The latch's false arm, which the bridge really does push: `setActive(isActive ?? false)`
      // runs for every mounted-but-background tab (`userManagement.bridge.ts:44-46`). It must
      // not open the gate.
      parked.setActive(false);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(parked.tab.peek()).toBeUndefined();

      // Now the state a USER can be looking at: the tab is shown (latched + activated, so the
      // member is resumed) and its record cannot be read. `tabRecord.client.integration.test.ts`'s third case
      // makes the same condition the same way; here it is what keeps the id undefined while
      // the view paints its full toolbar.
      faults2.failAlways('tab.get', new Error('workspace database is locked'));
      parked.setActive(true);
      await harness.trpc.tab.activate.mutate({ id: tabId });
      await waitFor(() => faults2.observed.some((op) => op.path === 'tab.get'), {
        label: 'the record read the resume issued'
      });
      expect(parked.tab.peek()).toBeUndefined();
      expect(parked.connectionId.peek()).toBeUndefined();

      // The failure surfaces as the ERROR BANNER, through the same pair the view already
      // renders. The three reads below the record are all keyed off the connection id it
      // carries, so they are detached and report nothing at all — which is why the record's
      // own error has to lead the surface, or this state paints an empty users table as if
      // the connection had no users. It is also where the two `activeUsers*` computeds take
      // their `selfUserSub` arm without an auth-enabled server: `cap.canList` is false while
      // the capability has not answered.
      await waitFor(() => parked.isError.peek() === true, { label: 'the record error' });
      expect(parked.errorMessage.peek()).toContain('workspace database is locked');
      expect(parked.isLoading.peek()).toBe(false);

      const usersCalls = () => faults2.observed.filter((op) => op.path.startsWith('users.')).length;
      const before = usersCalls();

      // **The eight `if (!id) return` guards, and an honest note about what they are.** Every
      // one of these is a defensive contract, NOT a path a user can walk: the view gates each
      // affordance on a capability flag that is false whenever the id is missing — New User on
      // `cap.canCreateUser` and New Role on `cap.canManageRoles`
      // (`userManagement.view.tsx:484,490`), the Atlas button on `cap.mode`, and the three
      // per-user items on a row menu that is itself gated (`:162`) inside a list that is
      // empty. `capability.ts:39-51` is what makes every one of those flags false while the
      // capability has not answered — which it cannot do without the id. So this drives the
      // guard, and pins the reason the click behind it does not exist.
      parked.openConnectAtlas();
      parked.openCreateUser();
      parked.openEditUser(someone);
      parked.openChangePassword(someone);
      await parked.confirmDeleteUser(someone);
      parked.openCreateRole();
      parked.openEditRole(someRole);
      await parked.confirmDeleteRole(someRole);

      expect(fakes2.modals.opened).toEqual([]);
      expect(fakes2.confirm.asked).toEqual([]);
      expect(usersCalls()).toBe(before);

      // Refresh, by contrast, IS pressable here: the toolbar renders that button
      // unconditionally (`userManagement.view.tsx:496-504`), which is exactly the case the
      // command's own comment names — "a detached subscription (no connection id yet) is one
      // of the ways it can [reject]". The three record-gated refetches still reject and none
      // reaches the wire (a detached capability reads as `loading`, so the command takes its
      // `else selfUserSub.refetch()` arm — the self-only branch, reached with no auth
      // fixture); the RECORD read is the one that goes out, and while the fault stands it
      // fails again.
      expect(() => parked.refetch()).not.toThrow();
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(usersCalls()).toBe(before);
      expect(parked.tab.peek()).toBeUndefined();
      expect(parked.isError.peek()).toBe(true);

      // …and with the fault cleared the same button actually RECOVERS the tab: refetching
      // only the three record-gated reads left this state permanent, because none of them
      // has a key until the record lands. The record comes back, the connection id with it,
      // and the reads it gates finally run.
      faults2.clear();
      parked.refetch();
      await waitFor(() => parked.connectionId.peek() === target.connectionId, {
        label: 'the record the refresh recovered'
      });
      await waitFor(() => parked.isError.peek() === false, { label: 'the error clearing' });
      expect(parked.errorMessage.peek()).toBeNull();
      expect(usersCalls()).toBeGreaterThan(before);
    } finally {
      faults2.clear();
      root2.dispose();
    }
  }, 120_000);
});
