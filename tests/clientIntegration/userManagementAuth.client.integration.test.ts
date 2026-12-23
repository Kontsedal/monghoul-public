/**
 * User management with **access control on**: the modes `userManagement.client.integration.test.ts` cannot see.
 *
 * That file runs against `mongodb-plain`, which has no auth at all, so its capability is
 * `auth-disabled` for every case in it, and everything behind a connection whose account is
 * *scoped* stays dark there (`userManagement.controller.ts`: the `connectedUser` chain,
 * `selfUserSub`'s `enabled`, and `allUsers`' self arm), plus the flag algebra those modes select
 * in `capability.ts`. **`mongodb-scram` is that server** (`docker/docker-compose.test.yml`, port 27018,
 * root `testuser`/`testpass`).
 *
 * Three connections, three modes, and the mode is the SERVER's answer rather than a fixture's:
 *
 *  1. **`self-only`**: a user created here with nothing but `read` on one database. What decides
 *     the mode is `usersService.ts`: the privileges `connectionStatus` reports for the
 *     authenticated account, checked for `createUser`/`dropUser`/`grantRole`/`revokeRole`/
 *     `createRole`/`dropRole`. A `read` role carries none of them (it carries `find`,
 *     `listCollections`, `collStats`, …), so the account is `self-only`, and `readWrite` or
 *     `dbOwner` would land in the same place, while `userAdmin` would not. The role's database
 *     does not have to EXIST for the privileges to be reported, which is why this file seeds no
 *     data.
 *  2. **`full`**: the container's root account, which is the only mode with **no message**, and
 *     therefore the only one whose banner is `null` (`capability.ts`).
 *  3. **`atlas-readonly`**: a connection whose host merely *looks* like Atlas. `probeCapability`
 *     short-circuits on the host (`usersService.ts` → `atlasProbe.ts`) and answers without
 *     opening a socket when no API keys are stored, so this costs nothing and needs no Atlas. It
 *     is the mode where `canEditUser`'s BOTH arms are false, which is what makes the `self-only`
 *     case above an assertion rather than a coincidence.
 *
 * Mechanics worth knowing:
 *
 *  - **Users live in `admin.system.users` and survive everything.** The scoped account is
 *    suffixed per run and dropped in `afterAll` through the root connection, the same discipline
 *    the sibling file keeps.
 *  - **`arrange.ts`'s `arrangeConnection` is deliberately not used**: it hard-codes the plain
 *    server's URI and syncs databases, which the scoped account cannot list at all
 *    (`listDatabases` is not among its privileges). A user-management tab needs neither, only a
 *    connection row and the tab record that points at it.
 *  - **Each describe's tab PARKS the previous one** (trap 45's family: one active slot per
 *    panel), so the three describes each build their own tab in their own `beforeAll` and are
 *    ordered accordingly. Nothing here reaches back into an earlier describe's member.
 *
 * Needs `mongodb-scram` (docker/docker-compose.test.yml, 27018) and `bun run test:client:integration`
 *.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import type { userManagementController } from '@renderer/features/userManagement/userManagement.controller';
import {
  createIntegrationHarness,
  type IntegrationHarness,
  stopSharedSidecar,
  waitFor
} from '@tests/clientIntegration/harness';
import { addConnection } from '@tests/clientIntegration/profileRoutes';
import { sweepPrincipals } from '@tests/clientIntegration/sweepPrincipals';
import { MongoClient } from 'mongodb';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

type UserManagementApi = CtrlApi<typeof userManagementController>;

const SCRAM_HOST = '127.0.0.1:27018';
const ROOT_URI = `mongodb://testuser:testpass@${SCRAM_HOST}/?authSource=admin`;

/** Same reason as the sibling's: `dropDatabase()` never touches `admin.system.users`. */
const RUN = String(Date.now()).slice(-6);
const SCOPED_USER = `scoped_reader_${RUN}`;
const SCOPED_PASSWORD = 'scoped_hunter2hunter2';
/** Never created. A role's database need not exist for its privileges to be granted. */
const SCOPED_DB = `monghoul_it_selfonly_${RUN}`;
const SCOPED_URI = `mongodb://${SCOPED_USER}:${SCOPED_PASSWORD}@${SCRAM_HOST}/?authSource=admin`;

/**
 * Nothing resolves this host and nothing has to: with no Atlas API keys stored for the
 * connection, the probe answers from the URI alone and never opens a socket.
 */
const ATLAS_URI = `mongodb://someone:secret@monghoul-it-${RUN}.abcde.mongodb.net:27017/?authSource=admin`;

let harness: IntegrationHarness;

interface ManagedTab {
  connectionId: string;
  api: UserManagementApi;
}

async function withRootMongo<T>(fn: (client: MongoClient) => Promise<T>): Promise<T> {
  const client = new MongoClient(ROOT_URI);
  try {
    await client.connect();
    return await fn(client);
  } finally {
    await client.close();
  }
}

/** How many times the file's client has sent `path` — the baseline every count needs (trap 31). */
function callsTo(path: string): number {
  return harness.faults.observed.filter((op) => op.path === path).length;
}

/**
 * A connection on `uri` plus a user-management tab for it, capability answered.
 *
 * `setActive(true)` is the once-shown latch every read is transitively gated on; the tab is
 * created active, so this is the idempotent push the bridge makes (the sibling's first case is
 * what pins that mechanic — here it is arrangement).
 */
async function arrangeUserManagementTab(name: string, uri: string): Promise<ManagedTab> {
  const created = await addConnection(harness.trpc, { name, uri });
  const tab = await harness.trpc.tab.addUserManagement.mutate({
    connectionId: created.id,
    title: `Users: ${name}`
  });
  await waitFor(() => harness.root.api.tabs.items.peek().some((item) => item.key === tab.id), {
    label: `the ${name} tab`
  });
  const member = harness.root.api.tabs.get(tab.id);
  if (!member || !('cap' in member)) throw new Error(`tab ${tab.id} is not a user-management tab`);
  const api = member as unknown as UserManagementApi;
  api.setActive(true);
  await waitFor(() => api.cap.peek().loading === false, { label: `the ${name} capability` });
  return { connectionId: created.id, api };
}

/**
 * The one principal this file makes. Its `afterAll` drops it by name already; the sweep
 * is for the runs that never reached an `afterAll`, each of which left a differently
 * stamped `scoped_reader_*` on the SCRAM container for good.
 */
const sweep = () =>
  withRootMongo((client) =>
    sweepPrincipals(client, { dbs: ['admin'], prefixes: ['scoped_reader'] })
  );

beforeAll(async () => {
  await sweep();
  await withRootMongo((client) =>
    client.db('admin').command({
      createUser: SCOPED_USER,
      pwd: SCOPED_PASSWORD,
      roles: [{ role: 'read', db: SCOPED_DB }]
    })
  );
  harness = await createIntegrationHarness();
}, 240_000);

beforeEach(() => {
  harness.faults.clear();
  harness.fakes.toasts.length = 0;
  harness.fakes.modals.opened.length = 0;
});

afterAll(async () => {
  await harness?.dispose();
  await stopSharedSidecar();
  await sweep();
});

describe('an account with no user-administration privileges', () => {
  let selfOnly: ManagedTab;

  beforeAll(async () => {
    selfOnly = await arrangeUserManagementTab(`self-only-${RUN}`, SCOPED_URI);
  }, 120_000);

  it('is put in self-only mode, with the connected account and an info banner', () => {
    const cap = selfOnly.api.cap.peek();
    // The mode the whole file exists for: auth IS on (the sibling's `auth-disabled` case is the
    // same flag reading `false`) and the account cannot administer anyone.
    expect(cap.mode).toBe('self-only');
    expect(cap.authEnabled).toBe(true);
    expect(cap.loading).toBe(false);
    expect(cap.canList).toBe(false);
    expect(cap.readOnly).toBe(true);
    expect(cap.canCreateUser).toBe(false);
    // `capability.ts:65` — self-only is the ONE mode that grants an edit without a list, and
    // the flag is mode-wide rather than per row (see the closing note of this describe).
    expect(cap.canEditUser).toBe(true);
    expect(cap.canDeleteUser).toBe(false);
    expect(cap.canManageRoles).toBe(false);
    // `capability.ts:72` — the `info` variant. Only `auth-disabled` gets `warning`.
    expect(cap.banner?.variant).toBe('info');
    expect(cap.banner?.message).toContain('userAdmin');
    expect(cap.atlasClusterName).toBeUndefined();
    // The identity the server read back off `connectionStatus`, which is what keys the self
    // read below — the auth database, not the database the role names.
    expect(cap.connectedUser).toEqual({ user: SCOPED_USER, db: 'admin' });
    expect(selfOnly.api.isError.peek()).toBe(false);
  }, 60_000);

  it('lists the connected account alone, and never asks for the list it may not have', async () => {
    const listBefore = callsTo('users.listUsers');

    // `controller:118-131` end to end: `connectedUser` supplies the key, the composite
    // `enabled` opens *because* `canList` is false, and `allUsers` takes its self arm.
    await waitFor(() => selfOnly.api.users.peek().length === 1, { label: 'the self row' });
    const self = selfOnly.api.users.peek().at(0);
    expect(self?.user).toBe(SCOPED_USER);
    expect(self?.db).toBe('admin');
    expect(self?._id).toBe(`admin.${SCOPED_USER}`);
    expect(self?.roles).toEqual([{ role: 'read', db: SCOPED_DB }]);

    // No baseline for this one, and that is the finding rather than sloppiness: the self read
    // fires the moment the capability lands, which is inside the `beforeAll` — so by the time
    // any case runs it has already happened, and "at least once for this file" is the honest
    // count (trap 31 from the other direction).
    expect(callsTo('users.getUser')).toBeGreaterThan(0);
    // The other half, and the point of the fallback: `listUsers` would be rejected by this
    // server ("not authorized on admin to execute command { usersInfo: 1 }"), so the gate has
    // to hold it back rather than let the view show an error.
    expect(callsTo('users.listUsers')).toBe(listBefore);
    expect(selfOnly.api.isError.peek()).toBe(false);
    expect(selfOnly.api.isLoading.peek()).toBe(false);
  }, 60_000);

  it('leaves the Roles view empty without fetching, because the same gate closes it', async () => {
    const before = callsTo('users.listRoles');
    selfOnly.api.setActiveView('roles');

    // Proving a negative, so this is one of the two places a fixed wait is honest: `rolesSub`'s
    // `enabled` carries `cap.canList` (`controller:153`), so the view change that fetches on
    // every other connection fetches nothing here.
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(selfOnly.api.roles.peek()).toEqual([]);
    expect(callsTo('users.listRoles')).toBe(before);
    expect(selfOnly.api.isError.peek()).toBe(false);
    selfOnly.api.setActiveView('users');
  }, 60_000);

  it('refreshes through the self read rather than the list read', async () => {
    const listBefore = callsTo('users.listUsers');
    const getBefore = callsTo('users.getUser');

    // `controller:277-278`'s `else` arm with a real subscription behind it. The sibling could
    // only reach it detached — where the refetch rejects and nothing goes to the wire — so this
    // is the first time the arm is observed doing its job.
    selfOnly.api.refetch();

    await waitFor(() => callsTo('users.getUser') > getBefore, {
      label: 'the self read the refresh issued'
    });
    expect(callsTo('users.listUsers')).toBe(listBefore);
    await waitFor(() => selfOnly.api.users.peek().length === 1, { label: 'the self row again' });
  }, 60_000);

  it('surfaces a failing self read as the users error, and recovers', async () => {
    // F on the read the capability SELECTED — `activeUsersError`'s second arm
    // (`controller:177`), which no `listUsers` fault can reach on this connection. The message
    // is the one this server really answers `usersInfo` with when the account may not run it.
    harness.faults.failAlways(
      'users.getUser',
      new Error('not authorized on admin to execute command { usersInfo: 1 }')
    );
    selfOnly.api.refetch();

    await waitFor(() => selfOnly.api.isError.peek() === true, { label: 'the self read error' });
    expect(selfOnly.api.errorMessage.peek()).toContain('not authorized');

    harness.faults.clear();
    selfOnly.api.refetch();
    await waitFor(() => selfOnly.api.isError.peek() === false, { label: 'the error clearing' });
    expect(selfOnly.api.errorMessage.peek()).toBeNull();
    await waitFor(() => selfOnly.api.users.peek().length === 1, { label: 'the self row restored' });
  }, 60_000);
});

describe('the root account, which the server puts in full mode', () => {
  let full: ManagedTab;

  beforeAll(async () => {
    full = await arrangeUserManagementTab(`full-${RUN}`, ROOT_URI);
  }, 120_000);

  it('is put in full mode, the one mode with no banner at all', () => {
    const cap = full.api.cap.peek();
    // `root` carries `createUser`, so `usersService.ts:335` picks `full` — and `full` is the
    // only mode `deriveCapability` leaves `message` undefined for, which is the `null` arm of
    // `capability.ts:71-73`. Every other mode this suite can reach has a banner.
    expect(cap.mode).toBe('full');
    expect(cap.banner).toBeNull();
    // Auth is on AND everything is permitted — the pair `auth-disabled` cannot produce, since
    // there `authEnabled` is false.
    expect(cap.authEnabled).toBe(true);
    expect(cap.canList).toBe(true);
    expect(cap.readOnly).toBe(false);
    expect(cap.canCreateUser).toBe(true);
    expect(cap.canEditUser).toBe(true);
    // `canDeleteUser` is `full || atlasManaged` — the only flag the two listable self-hosted
    // modes disagree on is not this one, but it is worth pinning beside `self-only`'s false.
    expect(cap.canDeleteUser).toBe(true);
    expect(cap.canManageRoles).toBe(true);
    expect(cap.connectedUser).toEqual({ user: 'testuser', db: 'admin' });
  }, 60_000);

  it('enumerates every account through the list read, and asks for no self', async () => {
    const getBefore = callsTo('users.getUser');

    // `allUsers`' first arm on an auth-enabled server: the list holds accounts other than the
    // connected one, including the scoped user the first describe connects as.
    await waitFor(() => full.api.users.peek().some((entry) => entry.user === SCOPED_USER), {
      label: 'the list read'
    });
    const names = full.api.users.peek().map((entry) => entry.user);
    expect(names).toContain('testuser');
    expect(names.length).toBeGreaterThan(1);

    // …and `selfUserSub` stays detached, because `enabled`'s `!cap.canList` term is false.
    expect(callsTo('users.getUser')).toBe(getBefore);
    expect(full.api.isError.peek()).toBe(false);
  }, 60_000);
});

describe('an Atlas host with no API keys', () => {
  let atlas: ManagedTab;

  beforeAll(async () => {
    atlas = await arrangeUserManagementTab(`atlas-${RUN}`, ATLAS_URI);
  }, 120_000);

  it('is read-only with an info banner, and reads nothing at all', async () => {
    const listBefore = callsTo('users.listUsers');
    const getBefore = callsTo('users.getUser');
    const cap = atlas.api.cap.peek();

    // No socket was opened to reach this: `probeCapability` sees an Atlas host, finds no stored
    // API keys, and `deriveAtlasCapability` answers `atlas-readonly` from the probe result
    // (`atlasUserProvider.ts:273-283`). Which is also why this case is fast on a host that does
    // not resolve.
    expect(cap.mode).toBe('atlas-readonly');
    expect(cap.authEnabled).toBe(true);
    expect(cap.canList).toBe(false);
    expect(cap.readOnly).toBe(true);
    // `capability.ts:65` with BOTH arms false — not listable, and not `self-only`. Together
    // with the first describe this pins the `||`, rather than one side of it.
    expect(cap.canEditUser).toBe(false);
    expect(cap.canCreateUser).toBe(false);
    expect(cap.canDeleteUser).toBe(false);
    expect(cap.canManageRoles).toBe(false);
    expect(cap.banner?.variant).toBe('info');
    expect(cap.banner?.message).toContain('Atlas');
    // The Atlas descriptor carries no authenticated user, so `controller:110` is `null` and the
    // last term of `selfUserSub`'s `enabled` (`:125`) is what holds the self read back — the
    // same closed gate as `self-only`, reached from the other side.
    expect(cap.connectedUser).toBeNull();
    expect(cap.atlasClusterName).toBeUndefined();

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(atlas.api.users.peek()).toEqual([]);
    expect(callsTo('users.listUsers')).toBe(listBefore);
    expect(callsTo('users.getUser')).toBe(getBefore);
    expect(atlas.api.isError.peek()).toBe(false);
  }, 60_000);
});
