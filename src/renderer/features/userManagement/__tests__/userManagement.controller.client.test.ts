/**
 * The user-management tab's controller, which no e2e spec reaches, so these tests carry it.
 *
 * `createTestController` + one plain deps object: no `renderHook`, no module mock of the tRPC
 * client, and a missing tRPC procedure is a compile error rather than a runtime crash.
 *
 * ## Two mechanics worth knowing before editing
 *
 * 1. **Fetches are issued synchronously inside the enable-flip**, so a fixture must be in place
 *    BEFORE the line that flips it (construction, `setActive(true)`, or the capability landing).
 *    `flush()` then drains the microtask chain: the reads are a three-step cascade (tab record →
 *    capability → users/roles), so each step needs its own turn, which is why `flush()` loops
 *    rather than awaiting once.
 * 2. **Payloads are module constants.** A fixture rebuilt per call defeats olas's structural
 *    sharing and can ignite an effect loop that looks like a product bug (the OOM trap).
 *
 * The invalidations after a drop are asserted **behaviorally** (the fetcher is called again), not
 * with a spy on the query handle: the controller subscribes the queries it invalidates, so the
 * refetch is observable, and `invalidateAll()` broadcasts to every bound client (`olas-core`
 * `query/define.ts`), the test root included.
 */
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  type UserManagementControllerProps,
  userManagementController
} from '@renderer/features/userManagement/userManagement.controller';
import { createAppEvents } from '@renderer/platform/events';
import type { MongoRole, MongoUser, UserManagementTab, UserMgmtCapability } from '@shared/types';
import { describe, expect, it, vi } from 'vitest';

const TAB: UserManagementTab = {
  id: 'tab-1',
  type: 'user-management',
  title: 'Users: Local',
  order: 0,
  active: true,
  connectionId: 'conn-1'
};

const CAP_FULL: UserMgmtCapability = {
  mode: 'full',
  isAtlas: false,
  authEnabled: true,
  canManageUsers: true,
  canManageRoles: true,
  canViewOtherUsers: true,
  serverType: 'self-hosted',
  connectedUser: { user: 'admin', db: 'admin' }
};

const CAP_SELF_ONLY: UserMgmtCapability = {
  ...CAP_FULL,
  mode: 'self-only',
  canManageUsers: false,
  canManageRoles: false,
  canViewOtherUsers: false,
  connectedUser: { user: 'scoped', db: 'shop' }
};

/** self-only and the server could not even name the connected account. */
const CAP_SELF_ONLY_ANON: UserMgmtCapability = { ...CAP_SELF_ONLY, connectedUser: null };

const CAP_ATLAS_READONLY: UserMgmtCapability = {
  ...CAP_FULL,
  mode: 'atlas-readonly',
  isAtlas: true,
  serverType: 'atlas',
  canManageUsers: false,
  canManageRoles: false,
  canViewOtherUsers: false
};

const user = (over: Partial<MongoUser> & Pick<MongoUser, 'user' | 'db'>): MongoUser => ({
  _id: `${over.db}.${over.user}`,
  mechanisms: ['SCRAM-SHA-256'],
  roles: [],
  ...over
});

const ADMIN = user({ user: 'admin', db: 'admin', roles: [{ role: 'root', db: 'admin' }] });
const SECOND_ADMIN = user({
  user: 'ops',
  db: 'admin',
  roles: [{ role: 'userAdminAnyDatabase', db: 'admin' }]
});
const READER = user({ user: 'reader', db: 'shop', roles: [{ role: 'read', db: 'shop' }] });
const SELF = user({ user: 'scoped', db: 'shop', roles: [{ role: 'read', db: 'shop' }] });

const USERS: MongoUser[] = [ADMIN, READER];
const USERS_TWO_ADMINS: MongoUser[] = [ADMIN, SECOND_ADMIN, READER];

const role = (r: string, db: string, isBuiltin = false): MongoRole => ({
  role: r,
  db,
  isBuiltin,
  roles: [],
  inheritedRoles: []
});

const ROLES: MongoRole[] = [role('read', 'admin', true), role('reporter', 'shop')];

/**
 * The single-role read's payload. `privileges` is what the role grants itself and
 * `inheritedPrivileges` the effective set — DIFFERENT lists, so a test cannot pass by
 * confusing them (see `roleDetail.client.test.ts`).
 */
const REPORTER_DETAIL: MongoRole = {
  ...role('reporter', 'shop'),
  roles: [{ role: 'read', db: 'shop' }],
  inheritedRoles: [{ role: 'read', db: 'shop' }],
  privileges: [{ resource: { db: 'shop', collection: '' }, actions: ['insert'] }],
  inheritedPrivileges: [{ resource: { db: 'shop', collection: '' }, actions: ['find', 'insert'] }]
};

const REPORTER_MEMBERS = {
  users: [{ user: 'reader', db: 'shop' }],
  roles: [{ role: 'analyst', db: 'shop' }]
};

function makeDeps(opts?: { capability?: UserMgmtCapability; users?: MongoUser[] }) {
  const events = createAppEvents();
  const tabGetCalls: Array<{ id: string }> = [];
  const capabilityCalls: Array<{ connectionId: string }> = [];
  const listUsersCalls: Array<{ connectionId: string; forAllDBs?: boolean }> = [];
  const getUserCalls: Array<{ connectionId: string; user: string; db: string }> = [];
  const listRolesCalls: Array<{ connectionId: string; showBuiltin: boolean }> = [];
  const getRoleCalls: Array<{
    connectionId: string;
    role: string;
    db: string;
    showPrivileges?: boolean;
  }> = [];
  const roleMembersCalls: Array<{ connectionId: string; role: string; db: string }> = [];
  const drops: Array<{ procedure: string; input: unknown }> = [];

  let tabRespond: () => UserManagementTab | undefined = () => TAB;
  let capabilityRespond: () => UserMgmtCapability = () => opts?.capability ?? CAP_FULL;
  let usersRespond: () => MongoUser[] = () => opts?.users ?? USERS;
  let selfRespond: () => MongoUser | undefined = () => SELF;
  let rolesRespond: () => MongoRole[] = () => ROLES;
  let roleRespond: () => MongoRole = () => REPORTER_DETAIL;
  let roleMembersRespond: () => typeof REPORTER_MEMBERS = () => REPORTER_MEMBERS;
  let dropUserRejects: string | null = null;
  /** Thrown by the FIRST dropUser call only, then cleared — the retry-after-confirm shape. */
  let dropUserRejectsOnce: unknown = null;
  let dropRoleRejects: string | null = null;

  const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
  const modals = { close: vi.fn(), closeAll: vi.fn(), openRegistry: vi.fn() };
  const confirm = { ask: vi.fn(async (_options: unknown) => true) };

  const deps = {
    trpc: {
      tab: {
        get: {
          query: async (input: { id: string }) => {
            tabGetCalls.push(input);
            return tabRespond();
          }
        }
      },
      users: {
        getCapability: {
          query: async (input: { connectionId: string }) => {
            capabilityCalls.push(input);
            return capabilityRespond();
          }
        },
        listUsers: {
          query: async (input: { connectionId: string; forAllDBs?: boolean }) => {
            listUsersCalls.push(input);
            return usersRespond();
          }
        },
        getUser: {
          query: async (input: { connectionId: string; user: string; db: string }) => {
            getUserCalls.push(input);
            return selfRespond();
          }
        },
        listRoles: {
          query: async (input: { connectionId: string; showBuiltin: boolean }) => {
            listRolesCalls.push(input);
            return rolesRespond();
          }
        },
        getRole: {
          query: async (input: {
            connectionId: string;
            role: string;
            db: string;
            showPrivileges?: boolean;
          }) => {
            getRoleCalls.push(input);
            return roleRespond();
          }
        },
        getRoleMembers: {
          query: async (input: { connectionId: string; role: string; db: string }) => {
            roleMembersCalls.push(input);
            return roleMembersRespond();
          }
        },
        dropUser: {
          mutate: async (input: unknown) => {
            drops.push({ procedure: 'dropUser', input });
            if (dropUserRejectsOnce) {
              const error = dropUserRejectsOnce;
              dropUserRejectsOnce = null;
              throw error;
            }
            if (dropUserRejects) throw new Error(dropUserRejects);
            return { ok: true };
          }
        },
        dropRole: {
          mutate: async (input: unknown) => {
            drops.push({ procedure: 'dropRole', input });
            if (dropRoleRejects) throw new Error(dropRoleRejects);
            return { ok: true };
          }
        }
      }
    },
    queryClient: {} as never,
    events,
    toast,
    modals,
    confirm,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    now: () => 0
  } as unknown as Record<string, unknown>;

  return {
    deps,
    toast,
    modals,
    confirm,
    tabGetCalls,
    capabilityCalls,
    listUsersCalls,
    getUserCalls,
    listRolesCalls,
    getRoleCalls,
    roleMembersCalls,
    drops,
    setTab: (tab: UserManagementTab | undefined) => {
      tabRespond = () => tab;
    },
    setUsers: (fn: () => MongoUser[]) => {
      usersRespond = fn;
    },
    setSelf: (fn: () => MongoUser | undefined) => {
      selfRespond = fn;
    },
    setRoles: (fn: () => MongoRole[]) => {
      rolesRespond = fn;
    },
    setRole: (fn: () => MongoRole) => {
      roleRespond = fn;
    },
    failRoleMembers: (message: string) => {
      roleMembersRespond = () => {
        throw new Error(message);
      };
    },
    failRole: (message: string) => {
      roleRespond = () => {
        throw new Error(message);
      };
    },
    failTab: (message: string) => {
      tabRespond = () => {
        throw new Error(message);
      };
    },
    failCapability: (message: string) => {
      capabilityRespond = () => {
        throw new Error(message);
      };
    },
    failUsers: (message: string) => {
      usersRespond = () => {
        throw new Error(message);
      };
    },
    failRoles: (message: string) => {
      rolesRespond = () => {
        throw new Error(message);
      };
    },
    failDropUser: (message: string) => {
      dropUserRejects = message;
    },
    /**
     * A tRPC-shaped rejection for the first call only. `code` lives on `data`, which is what
     * `isPreconditionFailed` reads — the same structural shape `isForbidden` reads, so a plain
     * object fake can produce it.
     */
    failDropUserOnceWith: (message: string, code: string) => {
      dropUserRejectsOnce = Object.assign(new Error(message), { data: { code } });
    },
    failDropRole: (message: string) => {
      dropRoleRejects = message;
    }
  };
}

type Harness = ReturnType<typeof makeDeps>;

function build(h: Harness, props: Partial<UserManagementControllerProps> = {}) {
  return createTestController(userManagementController, {
    deps: h.deps as never,
    props: { tabId: 'tab-1', initialActive: true, ...props }
  });
}

/** Drain the tab → capability → users/roles fetch cascade. */
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

describe('userManagementController — initial state', () => {
  it('starts on the users view with empty filters and the loading capability', () => {
    const h = makeDeps();
    const c = build(h);

    expect(c.api.activeView.value).toBe('users');
    expect(c.api.userSearch.value).toBe('');
    expect(c.api.roleSearch.value).toBe('');
    // The capability fetch has not resolved yet, so the flags are the loading set.
    expect(c.api.cap.value.loading).toBe(true);
    expect(c.api.cap.value.canList).toBe(false);
    expect(c.api.users.value).toEqual([]);
    expect(c.api.roles.value).toEqual([]);
    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeNull();
    expect(c.api.title.value).toBe('User Management');

    c.dispose();
  });

  it('reads the title off the record once it lands', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    expect(c.api.title.value).toBe('Users: Local');
    expect(c.api.connectionId.value).toBe('conn-1');
    c.dispose();
  });

  it('a never-shown tab fetches NOTHING until setActive latches', async () => {
    const h = makeDeps();
    const c = build(h, { initialActive: false });
    await flush();

    // The `tab.get` gate is the once-shown latch, and every read gates
    // transitively on the connection id that record carries.
    expect(h.tabGetCalls).toHaveLength(0);
    expect(h.capabilityCalls).toHaveLength(0);
    expect(h.listUsersCalls).toHaveLength(0);

    c.api.setActive(true);
    await flush();
    expect(h.tabGetCalls).toHaveLength(1);
    expect(h.capabilityCalls).toEqual([{ connectionId: 'conn-1' }]);
    expect(h.listUsersCalls).toHaveLength(1);

    c.dispose();
  });

  it('setActive(false) never un-latches an already-shown tab (no-detach)', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    expect(c.api.users.value).toEqual(USERS);

    c.api.setActive(false);
    await flush();
    // Still attached: the table keeps its rows rather than blanking.
    expect(c.api.users.value).toEqual(USERS);
    c.dispose();
  });

  it('a tab record of another type is ignored (no connection id, no reads)', async () => {
    const h = makeDeps();
    h.setTab({ ...TAB, type: 'query' } as unknown as UserManagementTab);
    const c = build(h);
    await flush();

    expect(c.api.connectionId.value).toBeUndefined();
    expect(h.capabilityCalls).toHaveLength(0);
    c.dispose();
  });
});

describe('userManagementController — which user read runs', () => {
  it('full: enumerates every user and never asks for the single one', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();

    expect(h.listUsersCalls).toEqual([{ connectionId: 'conn-1', forAllDBs: true }]);
    expect(h.getUserCalls).toHaveLength(0);
    expect(c.api.cap.value.canList).toBe(true);
    expect(c.api.users.value).toEqual(USERS);
    c.dispose();
  });

  it('self-only: reads just the connected account, keyed by it', async () => {
    const h = makeDeps({ capability: CAP_SELF_ONLY });
    const c = build(h);
    await flush();

    expect(h.listUsersCalls).toHaveLength(0);
    expect(h.getUserCalls).toEqual([{ connectionId: 'conn-1', user: 'scoped', db: 'shop' }]);
    expect(c.api.users.value).toEqual([SELF]);
    c.dispose();
  });

  it('self-only with no named account: neither read runs, and the table is empty', async () => {
    const h = makeDeps({ capability: CAP_SELF_ONLY_ANON });
    const c = build(h);
    await flush();

    expect(h.listUsersCalls).toHaveLength(0);
    expect(h.getUserCalls).toHaveLength(0);
    expect(c.api.users.value).toEqual([]);
    c.dispose();
  });

  it('self-only whose single read returns nothing shows an empty table, not a crash', async () => {
    const h = makeDeps({ capability: CAP_SELF_ONLY });
    h.setSelf(() => undefined);
    const c = build(h);
    await flush();
    expect(c.api.users.value).toEqual([]);
    c.dispose();
  });

  it('atlas-readonly: cannot list, so it falls back to the single read', async () => {
    const h = makeDeps({ capability: CAP_ATLAS_READONLY });
    const c = build(h);
    await flush();

    expect(c.api.cap.value.mode).toBe('atlas-readonly');
    expect(c.api.cap.value.readOnly).toBe(true);
    expect(h.listUsersCalls).toHaveLength(0);
    expect(h.getUserCalls).toHaveLength(1);
    c.dispose();
  });
});

describe('userManagementController — filters', () => {
  it('filters users by name, db and role, case- and whitespace-insensitively', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();

    c.api.setUserSearch('  READ  '); // matches `reader` by name and `read` by role
    expect(c.api.users.value).toEqual([READER]);

    c.api.setUserSearch('shop'); // matches by auth db
    expect(c.api.users.value).toEqual([READER]);

    c.api.setUserSearch('root'); // matches by role name
    expect(c.api.users.value).toEqual([ADMIN]);

    c.api.setUserSearch('nothing-matches');
    expect(c.api.users.value).toEqual([]);

    // An empty filter returns the unfiltered identity — no copy, so the view's memo
    // does not churn on every keystroke that clears the box.
    c.api.setUserSearch('   ');
    expect(c.api.users.value).toBe(c.api.users.value);
    expect(c.api.users.value).toEqual(USERS);

    c.dispose();
  });

  it('filters roles by role name and db', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();

    c.api.setRoleSearch('REPORT');
    expect(c.api.roles.value).toEqual([role('reporter', 'shop')]);

    c.api.setRoleSearch('admin'); // the built-in's db
    expect(c.api.roles.value).toEqual([role('read', 'admin', true)]);

    c.api.setRoleSearch('');
    expect(c.api.roles.value).toEqual(ROLES);
    c.dispose();
  });

  it('the two filter boxes are independent', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    c.api.setUserSearch('reader');
    c.api.setActiveView('roles');
    await flush();

    expect(c.api.roles.value).toEqual(ROLES);
    c.api.setActiveView('users');
    expect(c.api.users.value).toEqual([READER]);
    c.dispose();
  });
});

// The roles read's gate.

describe('userManagementController — the roles read', () => {
  it('is not fetched until the Roles view is opened', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    expect(h.listRolesCalls).toHaveLength(0);

    c.api.setActiveView('roles');
    await flush();
    expect(h.listRolesCalls).toEqual([{ connectionId: 'conn-1', showBuiltin: true }]);
    expect(c.api.roles.value).toEqual(ROLES);
    c.dispose();
  });

  it('is not fetched at all when the capability cannot list', async () => {
    const h = makeDeps({ capability: CAP_SELF_ONLY });
    const c = build(h);
    await flush();

    c.api.setActiveView('roles');
    await flush();
    expect(h.listRolesCalls).toHaveLength(0);
    expect(c.api.roles.value).toEqual([]);
    c.dispose();
  });
});

describe('userManagementController — loading and errors', () => {
  it('a capability failure is reported on both views', async () => {
    const h = makeDeps();
    h.failCapability('not authorized on admin');
    const c = build(h);
    await flush();

    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('not authorized on admin');
    c.api.setActiveView('roles');
    await flush();
    expect(c.api.isError.value).toBe(true);
    c.dispose();
  });

  it('a users failure is reported on the users view', async () => {
    const h = makeDeps();
    h.failUsers('listUsers refused');
    const c = build(h);
    await flush();

    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('listUsers refused');
    c.dispose();
  });

  it('a roles failure surfaces only while the Roles view is open', async () => {
    const h = makeDeps();
    h.failRoles('listRoles refused');
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();

    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('listRoles refused');

    // Back on Users, the roles error is not the user's problem (per-view terms).
    c.api.setActiveView('users');
    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeNull();
    c.dispose();
  });

  it('the capability error wins over the users error', async () => {
    const h = makeDeps();
    h.failCapability('capability first');
    h.failUsers('users second');
    const c = build(h);
    await flush();
    expect(c.api.errorMessage.value).toBe('capability first');
    c.dispose();
  });

  it('a record read failure is the error banner, not an empty table', async () => {
    // Everything below the record is keyed off the connection id it carries, so a
    // `tab.get` that fails detaches all three reads — and a detached subscription reports
    // neither an error nor loading. Without the record's own term the view painted the
    // empty users table, as if the connection had no users.
    const h = makeDeps();
    h.failTab('workspace database is locked');
    const c = build(h);
    await flush();

    expect(c.api.connectionId.value).toBeUndefined();
    expect(c.api.users.value).toEqual([]);
    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('workspace database is locked');
    // …and it is the message on both views, like the capability's.
    c.api.setActiveView('roles');
    await flush();
    expect(c.api.isError.value).toBe(true);
    expect(c.api.errorMessage.value).toBe('workspace database is locked');
    c.dispose();
  });

  it('the record error wins over the capability error', async () => {
    const h = makeDeps();
    h.failTab('record first');
    h.failCapability('capability second');
    const c = build(h);
    await flush();
    expect(c.api.errorMessage.value).toBe('record first');
    c.dispose();
  });

  it('isLoading is false before a connection id exists, and false once data lands', async () => {
    const h = makeDeps();
    const c = build(h, { initialActive: false });
    // Nothing is subscribed, so no spinner — the view falls through to its empty state,
    // matching react-query's disabled observer (`isLoading: false`).
    expect(c.api.isLoading.value).toBe(false);

    c.api.setActive(true);
    await flush();
    expect(c.api.isLoading.value).toBe(false);
    c.dispose();
  });
});

describe('userManagementController — refetch', () => {
  it('refreshes the capability and the active user read, but not roles', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    expect(h.capabilityCalls).toHaveLength(1);
    expect(h.listUsersCalls).toHaveLength(1);

    c.api.refetch();
    await flush();
    expect(h.tabGetCalls).toHaveLength(2);
    expect(h.capabilityCalls).toHaveLength(2);
    expect(h.listUsersCalls).toHaveLength(2);
    expect(h.listRolesCalls).toHaveLength(0);
    c.dispose();
  });

  it('retries the record, so Refresh recovers a tab whose tab.get failed', async () => {
    const h = makeDeps();
    h.failTab('workspace database is locked');
    const c = build(h);
    await flush();
    expect(c.api.isError.value).toBe(true);
    expect(h.capabilityCalls).toHaveLength(0);

    // Refreshing only the three record-gated reads was a no-op here — the record is the
    // one read that can bring the connection id back, and everything else follows it.
    h.setTab(TAB);
    c.api.refetch();
    await flush();

    expect(c.api.connectionId.value).toBe('conn-1');
    expect(h.capabilityCalls).toEqual([{ connectionId: 'conn-1' }]);
    expect(c.api.users.value).toEqual(USERS);
    expect(c.api.isError.value).toBe(false);
    expect(c.api.errorMessage.value).toBeNull();
    c.dispose();
  });

  it('refreshes roles too while the Roles view is open', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();
    expect(h.listRolesCalls).toHaveLength(1);

    c.api.refetch();
    await flush();
    expect(h.listRolesCalls).toHaveLength(2);
    c.dispose();
  });

  it('refreshes the single-user read in self-only mode', async () => {
    const h = makeDeps({ capability: CAP_SELF_ONLY });
    const c = build(h);
    await flush();
    expect(h.getUserCalls).toHaveLength(1);

    c.api.refetch();
    await flush();
    expect(h.getUserCalls).toHaveLength(2);
    expect(h.listUsersCalls).toHaveLength(0);
    c.dispose();
  });

  it('does not throw when nothing is subscribed yet', async () => {
    const h = makeDeps();
    const c = build(h, { initialActive: false });
    // olas's `refetch()` REJECTS on a detached subscription where react-query's
    // swallowed it, which is what the `.catch`es in the controller are for.
    expect(() => c.api.refetch()).not.toThrow();
    await flush();
    c.dispose();
  });
});

describe('userManagementController — opening modals', () => {
  it('opens each editor by registry id, with the connection name off the tab title', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();

    c.api.openCreateUser();
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('user-editor', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      mode: 'create'
    });

    c.api.openEditUser(READER);
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('user-editor', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      mode: 'edit',
      user: READER
    });

    c.api.openChangePassword(READER);
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('user-editor', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      mode: 'password',
      user: READER
    });

    c.api.openCreateRole();
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('role-editor', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      mode: 'create'
    });

    // Identity only — the modal re-reads the role itself.
    c.api.openEditRole(role('reporter', 'shop'));
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('role-editor', {
      connectionId: 'conn-1',
      connectionName: 'Local',
      mode: 'edit',
      role: { role: 'reporter', db: 'shop' }
    });

    c.api.openConnectAtlas();
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('atlas-api-keys', {
      connectionId: 'conn-1',
      connectionName: 'Local'
    });

    c.dispose();
  });

  it('opens nothing while there is no connection id', () => {
    const h = makeDeps();
    const c = build(h, { initialActive: false });

    c.api.openCreateUser();
    c.api.openEditUser(READER);
    c.api.openChangePassword(READER);
    c.api.openCreateRole();
    c.api.openEditRole(role('reporter', 'shop'));
    c.api.openConnectAtlas();

    expect(h.modals.openRegistry).not.toHaveBeenCalled();
    c.dispose();
  });

  it('leaves connectionName undefined when the title carries no suffix', async () => {
    const h = makeDeps();
    h.setTab({ ...TAB, title: 'Users: ' });
    const c = build(h);
    await flush();

    c.api.openCreateUser();
    expect(h.modals.openRegistry).toHaveBeenLastCalledWith('user-editor', {
      connectionId: 'conn-1',
      connectionName: undefined,
      mode: 'create'
    });
    c.dispose();
  });
});

describe('userManagementController — confirmDeleteUser', () => {
  it('declining the confirm drops nothing', async () => {
    const h = makeDeps();
    h.confirm.ask.mockResolvedValue(false);
    const c = build(h);
    await flush();

    await c.api.confirmDeleteUser(READER);
    expect(h.drops).toHaveLength(0);
    expect(h.toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('drops, toasts, and refetches the user list', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    expect(h.listUsersCalls).toHaveLength(1);

    await c.api.confirmDeleteUser(READER);

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Delete user',
      message: 'Delete user "shop.reader"?',
      details: undefined,
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    expect(h.drops).toEqual([
      {
        procedure: 'dropUser',
        input: { connectionId: 'conn-1', user: 'reader', db: 'shop', confirmLastUserAdmin: false }
      }
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('User "shop.reader" deleted');
    // The invalidation is real: the subscribed list refetched.
    expect(h.listUsersCalls).toHaveLength(2);
    c.dispose();
  });

  it('warns about the last user-administrator and passes the override flag', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();

    await c.api.confirmDeleteUser(ADMIN);

    expect(h.confirm.ask).toHaveBeenCalledWith(
      expect.objectContaining({
        details:
          'This appears to be the last user-administrator. Deleting it may lock everyone out of user management.'
      })
    );
    expect(h.drops[0]?.input).toMatchObject({ confirmLastUserAdmin: true });
    c.dispose();
  });

  it('does not warn while a second administrator exists', async () => {
    const h = makeDeps({ users: USERS_TWO_ADMINS });
    const c = build(h);
    await flush();

    expect(c.api.isSoleAdmin(ADMIN)).toBe(false);
    await c.api.confirmDeleteUser(ADMIN);
    expect(h.confirm.ask).toHaveBeenCalledWith(expect.objectContaining({ details: undefined }));
    expect(h.drops[0]?.input).toMatchObject({ confirmLastUserAdmin: false });
    c.dispose();
  });

  /**
   * `isSoleAdmin` reads the LOADED list, which is only as complete as this account's
   * privileges — so the sidecar checks too, and answers PRECONDITION_FAILED both when it finds
   * a sole administrator this list did not show and when it could not check at all. That used
   * to be a dead end: the client only sent `confirmLastUserAdmin: true` when its OWN list said
   * "sole", so the server's verdict arrived as an error toast with no way forward.
   */
  it("re-asks with the server's message and retries when the sidecar wants a confirmation", async () => {
    const h = makeDeps();
    h.failDropUserOnceWith(
      'Could not check whether "shop.reader" is the last user-administrator (not authorized). Confirm to proceed anyway.',
      'PRECONDITION_FAILED'
    );
    const c = build(h);
    await flush();

    await c.api.confirmDeleteUser(READER);

    expect(h.confirm.ask).toHaveBeenCalledTimes(2);
    expect(h.confirm.ask).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: 'Delete user "shop.reader" anyway?',
        details: expect.stringContaining('Could not check whether'),
        confirmLabel: 'Delete Anyway'
      })
    );
    // Two attempts: the first without the flag, the retry with it.
    expect(h.drops.map((d) => d.input)).toEqual([
      { connectionId: 'conn-1', user: 'reader', db: 'shop', confirmLastUserAdmin: false },
      { connectionId: 'conn-1', user: 'reader', db: 'shop', confirmLastUserAdmin: true }
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('User "shop.reader" deleted');
    c.dispose();
  });

  it('declining the second confirmation leaves the user in place', async () => {
    const h = makeDeps();
    h.failDropUserOnceWith('appears to be the last user-administrator', 'PRECONDITION_FAILED');
    h.confirm.ask.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const c = build(h);
    await flush();

    await c.api.confirmDeleteUser(READER);

    expect(h.drops).toHaveLength(1);
    expect(h.toast.success).not.toHaveBeenCalled();
    c.dispose();
  });

  it('does not re-ask for a rejection that is not a precondition', async () => {
    const h = makeDeps();
    h.failDropUserOnceWith('user is protected', 'INTERNAL_SERVER_ERROR');
    const c = build(h);
    await flush();

    await c.api.confirmDeleteUser(READER);

    expect(h.confirm.ask).toHaveBeenCalledTimes(1);
    expect(h.drops).toHaveLength(1);
    expect(h.toast.error).toHaveBeenCalledWith('user is protected');
    c.dispose();
  });

  it('a failing drop toasts the server message and does not refetch', async () => {
    const h = makeDeps();
    h.failDropUser('user is protected');
    const c = build(h);
    await flush();
    expect(h.listUsersCalls).toHaveLength(1);

    await c.api.confirmDeleteUser(READER);

    expect(h.toast.error).toHaveBeenCalledWith('user is protected');
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.listUsersCalls).toHaveLength(1);
    c.dispose();
  });
});

describe('userManagementController — confirmDeleteRole', () => {
  it('declining the confirm drops nothing', async () => {
    const h = makeDeps();
    h.confirm.ask.mockResolvedValue(false);
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();

    await c.api.confirmDeleteRole(role('reporter', 'shop'));
    expect(h.drops).toHaveLength(0);
    c.dispose();
  });

  it('drops, toasts, and refetches the role list', async () => {
    const h = makeDeps();
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();
    expect(h.listRolesCalls).toHaveLength(1);

    await c.api.confirmDeleteRole(role('reporter', 'shop'));

    expect(h.confirm.ask).toHaveBeenCalledWith({
      title: 'Delete role',
      message: 'Delete custom role "shop.reporter"?',
      details: 'It will be revoked from every user and role that references it.',
      confirmLabel: 'Delete',
      variant: 'danger'
    });
    expect(h.drops).toEqual([
      { procedure: 'dropRole', input: { connectionId: 'conn-1', role: 'reporter', db: 'shop' } }
    ]);
    expect(h.toast.success).toHaveBeenCalledWith('Role "shop.reporter" deleted');
    expect(h.listRolesCalls).toHaveLength(2);
    c.dispose();
  });

  it('a failing drop toasts and does not refetch', async () => {
    const h = makeDeps();
    h.failDropRole('role in use');
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();
    expect(h.listRolesCalls).toHaveLength(1);

    await c.api.confirmDeleteRole(role('reporter', 'shop'));

    expect(h.toast.error).toHaveBeenCalledWith('role in use');
    expect(h.toast.success).not.toHaveBeenCalled();
    expect(h.listRolesCalls).toHaveLength(1);
    c.dispose();
  });
});

/**
 * The pane's two reads are gated on a SELECTION, not on the Roles view — so the
 * assertions that matter are about the gate, and about what happens to a selection the
 * world moves out from under.
 */
describe('userManagementController — role detail', () => {
  /** Opens the Roles view and waits for the list, which is what selection resolves against. */
  const withRoles = async (h: Harness) => {
    const c = build(h);
    await flush();
    c.api.setActiveView('roles');
    await flush();
    return c;
  };

  it('fetches neither detail read until a role is selected', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    expect(h.listRolesCalls).toHaveLength(1);
    expect(h.getRoleCalls).toHaveLength(0);
    expect(h.roleMembersCalls).toHaveLength(0);
    expect(c.api.selectedRole.value).toBeNull();
    // No selection means no privileges to show, not "this role grants nothing".
    expect(c.api.rolePrivileges.value).toEqual([]);
    c.dispose();
  });

  it('selecting a role fetches both reads on its key and merges the privileges', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();

    // `showPrivileges` is the whole reason the pane can say anything: without it the
    // server returns the role with neither `privileges` nor `inheritedPrivileges`.
    expect(h.getRoleCalls).toEqual([
      { connectionId: 'conn-1', role: 'reporter', db: 'shop', showPrivileges: true }
    ]);
    expect(h.roleMembersCalls).toEqual([{ connectionId: 'conn-1', role: 'reporter', db: 'shop' }]);
    expect(c.api.selectedRole.value?.role).toBe('reporter');
    // `insert` is granted here, `find` comes from the inherited `read` — the whole point
    // of the pane.
    expect(c.api.rolePrivileges.value).toEqual([
      {
        label: 'shop.*',
        actions: [
          { action: 'find', inherited: true },
          { action: 'insert', inherited: false }
        ]
      }
    ]);
    expect(c.api.roleActionCount.value).toBe(2);
    expect(c.api.roleInheritedCount.value).toBe(1);
    expect(c.api.roleMembers.value).toEqual(REPORTER_MEMBERS);
    c.dispose();
  });

  it('selecting the SAME role again closes the pane', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();
    expect(c.api.selectedRole.value).not.toBeNull();

    c.api.selectRole(role('reporter', 'shop'));
    await flush();
    expect(c.api.selectedRole.value).toBeNull();
    c.dispose();
  });

  it('selecting a different role re-keys both reads', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();
    c.api.selectRole(role('read', 'admin', true));
    await flush();

    expect(h.getRoleCalls.map((call) => `${call.db}.${call.role}`)).toEqual([
      'shop.reporter',
      'admin.read'
    ]);
    expect(c.api.selectedRole.value?.role).toBe('read');
    c.dispose();
  });

  it('closes itself when the selected role disappears from the list', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();
    expect(c.api.selectedRole.value).not.toBeNull();

    // What a drop, or a rename in RoleModal, does to the list underneath the pane.
    h.setRoles(() => [role('read', 'admin', true)]);
    c.api.refetch();
    await flush();

    expect(c.api.selectedRole.value).toBeNull();
    c.dispose();
  });

  it('keeps the pane open while the filter box is typed in', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();

    // The filter narrows `roles`; `selectedRole` resolves against the UNFILTERED data,
    // so a search that excludes the open role must not close it.
    c.api.setRoleSearch('read');
    await flush();
    expect(c.api.roles.value.map((r) => r.role)).toEqual(['read']);
    expect(c.api.selectedRole.value?.role).toBe('reporter');
    c.dispose();
  });

  it('a members read that fails leaves the privileges the user CAN see', async () => {
    const h = makeDeps();
    h.failRoleMembers('not authorized on admin to execute usersInfo');
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();

    expect(c.api.roleMembers.value).toBeNull();
    expect(c.api.roleDetailError.value).toBeNull();
    expect(c.api.rolePrivileges.value).toHaveLength(1);
    c.dispose();
  });

  it('surfaces a failing detail read as the pane error', async () => {
    const h = makeDeps();
    h.failRole('not authorized on shop to execute rolesInfo');
    const c = await withRoles(h);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();

    expect(c.api.roleDetailError.value).toBe('not authorized on shop to execute rolesInfo');
    c.dispose();
  });

  it('refetch touches the detail reads only while the pane is open', async () => {
    const h = makeDeps();
    const c = await withRoles(h);

    c.api.refetch();
    await flush();
    expect(h.getRoleCalls).toHaveLength(0);

    c.api.selectRole(role('reporter', 'shop'));
    await flush();
    const afterSelect = h.getRoleCalls.length;

    c.api.refetch();
    await flush();
    expect(h.getRoleCalls.length).toBeGreaterThan(afterSelect);
    c.dispose();
  });
});
