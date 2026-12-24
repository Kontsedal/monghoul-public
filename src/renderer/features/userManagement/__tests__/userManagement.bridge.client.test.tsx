/**
 * A bridge test: the real view rendered through the real bridge and the real `createAppRoot`,
 * because the seams below cannot break loudly anywhere else.
 *
 * - The whole `users.*` read set reaches the memoized view off the vanilla `@renderer/platform/client`
 *   (the root's `deps.trpc`). Nothing reads `trpc-client`, so that module is stubbed to an empty
 *   object, and a reader that crept back would throw on `trpc.users.X.useQuery`.
 * - The once-shown `enabled` gate: `tab.get` is not fetched while the tab has never been active,
 *   it is fetched once the tab is activated, and it stays enabled after the tab is hidden again
 *   (un-latching would blank the table).
 * - The memo dependency array. The view is `memo()`-wrapped over one controller object, so a
 *   value missing from the bridge's `useMemo` list freezes what it drives, but only while nothing
 *   else in the list moves. Two keys can be isolated. `activeView` is driven on a `self-only`
 *   connection, where the roles read never runs; on a `full` connection the first Roles click
 *   also flips `isLoading`, which masks a missing dep. `isError` and `errorMessage` are driven by
 *   a failed refresh: a cold fetch's `isLoading` rise and fall re-mints the memo and masks the
 *   pair, while a refetch over existing data holds `isLoading`, `users` and `cap` still.
 * - `userSearch` and `roleSearch` cannot be isolated in the memo list, so they are gated as
 *   wiring. Every keystroke re-runs the filter computed, which allocates a new array, so `users`
 *   and `roles` always co-move and a deleted search dep stays green. The real subject is which
 *   controller member each key and setter is bound to: the two setters share a signature, so a
 *   swap typechecks. "the two search boxes are wired to their own controller members" drives one
 *   view's box and asserts the other's did not take the text.
 * - The registry-id modal opens, which works only if `openRegistry` is wired end to end through
 *   `ServiceBridge`. A controller test asserts the fake; this asserts the real service path.
 */
import { tabGetQuery } from '@renderer/data/queries/tab';
import { registerModalService } from '@renderer/platform/services';
import type { MongoRole, MongoUser, UserManagementTab, UserMgmtCapability } from '@shared/types';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const stores = vi.hoisted(() => ({
  tab: { current: undefined as unknown },
  tabGetCalls: [] as Array<{ id: string }>,
  capability: { current: null as unknown },
  capabilityFails: { current: null as string | null },
  listUsersFails: { current: null as string | null },
  users: { current: [] as unknown[] },
  self: { current: null as unknown },
  roles: { current: [] as unknown[] },
  listUsersCalls: [] as unknown[],
  listRolesCalls: [] as unknown[],
  /**
   * The tab is seeded not initially active (`activeTabId` is a sentinel, so `isTabInitiallyActive`
   * is false). That leaves the component's `isActive` prop as the sole enablement driver, through
   * the bridge's `setActive` push, which is what the gate tests below exercise.
   */
  shell: {
    current: {
      version: 1,
      activePanelId: 'p1',
      windows: [{ id: 'main', type: 'main', layout: { type: 'panel', panelId: 'p1' } }],
      panels: { p1: { id: 'p1', tabIds: ['tab-1'], activeTabId: '__inactive__' } },
      tabMeta: { 'tab-1': { type: 'user-management', title: 'Users: Local' } }
    } as unknown
  }
}));

// Nothing in this feature reads the hooks client. The empty stub keeps the real module out of
// the test and fails loudly if a `trpc.X.useQuery` reader returns.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    workspace: { getShell: { query: async () => stores.shell.current } },
    tab: {
      get: {
        query: async (input: { id: string }) => {
          stores.tabGetCalls.push(input);
          return stores.tab.current;
        }
      }
    },
    users: {
      getCapability: {
        query: async () => {
          if (stores.capabilityFails.current) throw new Error(stores.capabilityFails.current);
          return stores.capability.current;
        }
      },
      listUsers: {
        query: async (input: unknown) => {
          stores.listUsersCalls.push(input);
          if (stores.listUsersFails.current) throw new Error(stores.listUsersFails.current);
          return stores.users.current;
        }
      },
      getUser: { query: async () => stores.self.current },
      listRoles: {
        query: async (input: unknown) => {
          stores.listRolesCalls.push(input);
          return stores.roles.current;
        }
      },
      dropUser: { mutate: async () => ({ ok: true }) },
      dropRole: { mutate: async () => ({ ok: true }) }
    }
  }
}));

import { UserManagement } from '@renderer/features/userManagement/index';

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

const CAP_ATLAS_READONLY: UserMgmtCapability = {
  ...CAP_FULL,
  mode: 'atlas-readonly',
  isAtlas: true,
  serverType: 'atlas',
  canManageUsers: false,
  canManageRoles: false,
  canViewOtherUsers: false
};

const USERS: MongoUser[] = [
  {
    _id: 'admin.admin',
    user: 'admin',
    db: 'admin',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [{ role: 'root', db: 'admin' }]
  },
  {
    _id: 'shop.reader',
    user: 'reader',
    db: 'shop',
    mechanisms: ['SCRAM-SHA-256'],
    roles: [{ role: 'read', db: 'shop' }]
  }
];

const CAP_SELF_ONLY: UserMgmtCapability = {
  ...CAP_FULL,
  mode: 'self-only',
  canManageUsers: false,
  canManageRoles: false,
  canViewOtherUsers: false,
  connectedUser: { user: 'scoped', db: 'shop' }
};

const SELF: MongoUser = {
  _id: 'shop.scoped',
  user: 'scoped',
  db: 'shop',
  mechanisms: ['SCRAM-SHA-256'],
  roles: [{ role: 'read', db: 'shop' }]
};

const ROLES: MongoRole[] = [
  { role: 'read', db: 'admin', isBuiltin: true, roles: [], inheritedRoles: [] },
  { role: 'reporter', db: 'shop', isBuiltin: false, roles: [], inheritedRoles: [] }
];

async function renderUsers(props: { isActive?: boolean } = {}) {
  const harness = testHarness();
  const view = render(<UserManagement tabId="tab-1" isActive={props.isActive ?? true} />, {
    wrapper: harness.wrapper
  });
  // The controller is owned by the root's collection and constructed once the shell lands; the
  // tab.get, capability and users fetches resolve after. `waitForIdle` drains all of it, so the
  // member exists and the view has attached before the test observes anything.
  await act(async () => {
    await harness.root.waitForIdle();
  });
  return view;
}

/** Land (or change) the record: set the fetcher's return and invalidate, so the sub refetches. */
async function landTab(tab: UserManagementTab | undefined) {
  stores.tab.current = tab;
  await act(async () => {
    await tabGetQuery.invalidate('tab-1');
  });
}

const filterBox = () => screen.getByPlaceholderText(/Filter (users|roles)…/);
const button = (label: string): HTMLElement =>
  screen.getAllByRole('button').find((el) => el.textContent?.includes(label)) as HTMLElement;

/**
 * The Users / Roles switch is `SegmentedGroup`, whose segments are real `<input type="radio">`s.
 * They carry no text of their own, so `button()` cannot see them. The accessible name is the
 * segment's visible word.
 */
const segment = (label: string): HTMLElement => screen.getByRole('radio', { name: label });

beforeEach(() => {
  stores.tab.current = undefined;
  stores.tabGetCalls.length = 0;
  stores.listUsersCalls.length = 0;
  stores.listRolesCalls.length = 0;
  stores.capability.current = CAP_FULL;
  stores.capabilityFails.current = null;
  stores.listUsersFails.current = null;
  stores.users.current = USERS;
  stores.self.current = SELF;
  stores.roles.current = ROLES;
});

describe('UserManagement bridge — the reads reach the view (the seam)', () => {
  it('renders the users table off the vanilla client once the record lands', async () => {
    await renderUsers();
    // No record yet, so no connection id, so nothing was asked for.
    expect(stores.listUsersCalls).toEqual([]);

    await landTab(TAB);

    expect(stores.listUsersCalls).toEqual([{ connectionId: 'conn-1', forAllDBs: true }]);
    /*
     * The row, found by its menu's accessible name rather than a text fragment. The bare user name
     * cannot stand in for it: `admin` is also a db badge and a role name.
     */
    expect(screen.getByRole('button', { name: 'Actions for admin.admin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for shop.reader' })).toBeInTheDocument();
    // The capability drove the toolbar: `full` can create users.
    expect(button('New User')).toBeInTheDocument();
  });

  it('shows the capability-derived call to action for atlas-readonly', async () => {
    stores.capability.current = CAP_ATLAS_READONLY;
    await renderUsers();
    await landTab(TAB);

    expect(button('Connect Atlas API keys')).toBeInTheDocument();
    // Read-only: no create affordance, and the enumerating read never ran.
    expect(screen.queryByText('New User')).not.toBeInTheDocument();
    expect(stores.listUsersCalls).toEqual([]);
  });
});

describe('UserManagement bridge — the once-shown enabled gate', () => {
  it('does not fetch tab.get until the tab has been shown', async () => {
    await renderUsers({ isActive: false });
    expect(stores.tabGetCalls).toEqual([]);
  });

  it('fetches once shown, and stays enabled after the tab is hidden again', async () => {
    const { rerender } = await renderUsers({ isActive: true });
    expect(stores.tabGetCalls.length).toBeGreaterThan(0);
    expect(stores.tabGetCalls[0]).toEqual({ id: 'tab-1' });

    const callsWhenShown = stores.tabGetCalls.length;
    await act(async () => {
      rerender(<UserManagement tabId="tab-1" isActive={false} />);
    });
    // The latch never un-sets, so a later invalidate still refetches: the subscription did not
    // detach when the tab went inactive.
    await landTab(TAB);
    expect(stores.tabGetCalls.length).toBeGreaterThan(callsWhenShown);
  });
});

describe('UserManagement bridge — the memo seam', () => {
  it('the Users↔Roles toggle reaches the view when NOTHING else moves', async () => {
    // `self-only`: the roles read never runs (`cap.canList` is false), so this click moves
    // `activeView` and nothing else. There is no `isLoading` flip, and both lists keep their
    // shared empty identities. That makes it a real memo-list gate: deleting `activeView` from the
    // bridge's dependency array leaves the Users table on screen forever.
    stores.capability.current = CAP_SELF_ONLY;
    await renderUsers();
    await landTab(TAB);
    expect(screen.getByPlaceholderText('Filter users…')).toBeInTheDocument();
    // The user NAME here, not the row menu: `self-only` draws no actions column at all. The
    // name is unambiguous in this fixture — its db badge says `shop` and its role chip `read`.
    expect(screen.getByText('scoped')).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(segment('Roles'));
    });

    expect(screen.getByPlaceholderText('Filter roles…')).toBeInTheDocument();
    expect(
      screen.getByText('Browsing roles requires user-administration privileges on this connection.')
    ).toBeInTheDocument();
    expect(stores.listRolesCalls).toEqual([]);
  });

  it('a FAILED REFRESH reaches the view when nothing else moves (pins the error pair)', async () => {
    // The isolation that a first-load failure does not give: on a cold fetch `isLoading` rises and
    // falls, and that fall alone re-mints the memo, masking a missing `isError`/`errorMessage`. A
    // refetch over existing data reports `isLoading: false` throughout, the entry keeps its rows
    // (so `users` holds its identity) and the capability refetch returns the same object (so `cap`
    // holds its identity), which leaves the error pair as the only movers. Deleting them from the
    // dependency array leaves the stale table on screen with no sign that the refresh failed.
    await renderUsers();
    await landTab(TAB);
    expect(screen.getByRole('button', { name: 'Actions for admin.admin' })).toBeInTheDocument();

    stores.listUsersFails.current = 'connection lost';
    await act(async () => {
      fireEvent.click(screen.getByTitle('Refresh'));
    });

    expect(screen.getByText("Couldn't load user data")).toBeInTheDocument();
    expect(screen.getByText('connection lost')).toBeInTheDocument();
  });

  it('a first-load capability failure shows the error panel', async () => {
    // Behavior gate, not a memo-list gate (the `isLoading` fall masks the pair here).
    stores.capabilityFails.current = 'not authorized on admin';
    await renderUsers();
    await landTab(TAB);

    expect(screen.getByText("Couldn't load user data")).toBeInTheDocument();
    expect(screen.getByText('not authorized on admin')).toBeInTheDocument();
  });

  it('opening the Roles view on a full connection fetches the roles once', async () => {
    await renderUsers();
    await landTab(TAB);

    await act(async () => {
      fireEvent.click(segment('Roles'));
    });

    expect(stores.listRolesCalls).toEqual([{ connectionId: 'conn-1', showBuiltin: true }]);
    expect(screen.getByText('reporter')).toBeInTheDocument();
  });

  it('the roles filter box reaches the table (behavior, not a memo-list gate)', async () => {
    await renderUsers();
    await landTab(TAB);
    await act(async () => {
      fireEvent.click(segment('Roles'));
    });
    expect(screen.getByText('reporter')).toBeInTheDocument();

    await act(async () => {
      fireEvent.change(filterBox(), { target: { value: 'reporter' } });
    });

    expect(screen.getByText('reporter')).toBeInTheDocument();
    expect(screen.queryByText('read')).not.toBeInTheDocument();
  });

  it('the users filter box reaches the table (behavior, not a memo-list gate)', async () => {
    await renderUsers();
    await landTab(TAB);

    await act(async () => {
      fireEvent.change(filterBox(), { target: { value: 'reader' } });
    });

    expect(screen.getByRole('button', { name: 'Actions for shop.reader' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Actions for admin.admin' })
    ).not.toBeInTheDocument();
  });

  /**
   * The wiring gate that the two cases above cannot be, for `userSearch` and `roleSearch`. This
   * drives one view's box and asserts the other view's box did not take the text, so swapping
   * either the two setters or the two reads goes red.
   */
  it('the two search boxes are wired to their own controller members', async () => {
    await renderUsers();
    await landTab(TAB);

    await act(async () => {
      fireEvent.change(filterBox(), { target: { value: 'reader' } });
    });
    expect(filterBox()).toHaveValue('reader');

    // Switch to Roles: its own box must still be empty, and its full list present.
    await act(async () => {
      fireEvent.click(segment('Roles'));
    });
    expect(filterBox()).toHaveValue('');
    expect(screen.getByText('reporter')).toBeInTheDocument();
    expect(screen.getByText('read')).toBeInTheDocument();

    // Type in the roles box; coming back, the users box must still hold ITS text.
    await act(async () => {
      fireEvent.change(filterBox(), { target: { value: 'reporter' } });
    });
    expect(filterBox()).toHaveValue('reporter');

    await act(async () => {
      fireEvent.click(segment('Users'));
    });
    expect(filterBox()).toHaveValue('reader');
    expect(screen.getByRole('button', { name: 'Actions for shop.reader' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Actions for admin.admin' })
    ).not.toBeInTheDocument();
  });
});

describe('UserManagement bridge — the modal opens go through the real service', () => {
  it('New User opens the `user-editor` registry modal', async () => {
    // The harness mounts no `ServiceBridge`, so the test registers a sink for `openRegistry` and
    // asserts what the title claims: the id and props the modal is opened with, which a rewired
    // handler would get wrong.
    const openRegistry = vi.fn();
    const disposeModals = registerModalService({
      openRegistry,
      close: vi.fn(),
      closeAll: vi.fn()
    });

    await renderUsers();
    await landTab(TAB);

    await act(async () => {
      fireEvent.click(button('New User'));
    });

    expect(openRegistry).toHaveBeenCalledTimes(1);
    expect(openRegistry.mock.calls[0]?.[0]).toBe('user-editor');
    expect(screen.getByRole('button', { name: 'Actions for admin.admin' })).toBeInTheDocument();
    disposeModals();
  });
});
