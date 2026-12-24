/**
 * The command palette bridge. `CommandPaletteView` is `memo()`-wrapped and receives one controller
 * object, so every live value has to arrive as a value that moves. A controller test cannot gate
 * these seams, because it writes the signals itself.
 *
 * Four seams, each pinned by the case named after it:
 *
 * 1. **All three `api.*.set(data)` pushes**, one case each. Drop the `connections` push and
 *    `searchableItems` never holds a collection; drop the `favoriteQueries` one and no favorite is
 *    searchable; drop the `pinnedCollections` one and every collection renders unpinned (the pin
 *    star and the +5 ranking boost both vanish).
 * 2. **`use(api.search)` and the memo deps.** Dropping either freezes the input at its first
 *    value and no keystroke ever reaches the list.
 * 3. **Both callback pushes, and their `[api, callback]` dependencies.** Pushing once (or taking a
 *    callback as a construction prop) freezes App's first closure, the stale-closure bug the push
 *    shape exists to prevent. `onNavigate`'s identity moves in App; `onClose`'s is stable there
 *    (a `useCallback` over a bare `useState` setter), so its case guards the shape.
 * 4. **`isOpen` coming from the `open` prop.** Hardcoding `true` would be invisible in the app
 *    (the palette is only mounted while open) and wrong for every other caller.
 *
 * It is also the only place `deps.tips` runs end to end: the real `createAppRoot` hands the real
 * `tipsService` to the controller, and this file registers an impl the way `ServiceBridge` does
 * from `useShowTip()`.
 *
 * `vi.mock` on both tRPC clients is deliberate: the root's `deps.trpc` is the module-level vanilla
 * client. The hooks client is backed by a tiny subscribable store rather than a constant, so a
 * query resolving *after* mount is expressible (the memo-boundary case).
 */

import { __resetServicesForTest, registerTipsService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** Minimal observable store — what react-query gives a subscriber, and no more. */
const stores = vi.hoisted(() => {
  const make = (initial: unknown) => {
    let value = initial;
    const listeners = new Set<() => void>();
    return {
      get: () => value,
      set: (next: unknown) => {
        value = next;
        for (const listener of listeners) listener();
      },
      subscribe: (onChange: () => void) => {
        listeners.add(onChange);
        return () => {
          listeners.delete(onChange);
        };
      }
    };
  };
  return {
    connections: make(undefined),
    pinned: make(undefined),
    favorites: make(undefined),
    openTabs: [] as unknown[],
    closedTabs: [] as unknown[]
  };
});

// The vanilla client `createAppRoot` injects as `deps.trpc`: the olas queries fetch
// synchronously at construction, so this must not reach for a sidecar port.
vi.mock('@renderer/platform/client', () => ({
  trpcClient: {
    tab: {
      search: { query: async () => stores.openTabs },
      listClosedTabs: { query: async () => stores.closedTabs }
    },
    // `providerCatalog.listPins` + `favoriteQueries.getAll` are olas — their fetchers are
    // this vanilla client, reading the stores; a new value lands by setting the store + invalidate.
    // The catalog reads answer from the same store's nested tree.
    providerCatalog: {
      listPins: { query: async () => stores.pinned.get() },
      listCachedResources: {
        query: async (input: { pageSize: number; cursor?: string }) =>
          (await import('../../../../../.storybook/fixtures/catalogFromTree')).cachedResourcesFrom(
            stores.connections.get() ?? [],
            input
          )
      },
      describeChildren: {
        query: async (input: { connectionId: string; parent: { database: string } | null }) =>
          (await import('../../../../../.storybook/fixtures/catalogFromTree')).descriptionsFrom(
            stores.connections.get() ?? [],
            input
          )
      }
    },
    // The controller subscribes `profilesQuery`; its fetcher is this vanilla client, serving the
    // profile routes over the same rows. Imported at call time: this factory is hoisted above every
    // import.
    providerProfiles: {
      list: {
        query: async () =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => (stores.connections.get() ?? []) as unknown[])
            .list.query()
      },
      get: {
        query: async (input: { connectionId: string }) =>
          (await import('@tests/helpers/client/fakeProfiles'))
            .fakeProfileRoutes(() => (stores.connections.get() ?? []) as unknown[])
            .get.query(input)
      }
    },
    connectionTree: { getDbSchemas: { query: async () => [] } },
    favoriteQueries: { getAll: { query: async () => stores.favorites.get() } }
  }
}));

/** The palette's keys need a keybinding dispatcher, which `usePaletteKeys.client.test.tsx` mounts. */
vi.mock('@renderer/keybindings/useKeybindings', () => ({ useCommand: () => {} }));

import { cachedResourcesQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { pinnedCollectionsQuery } from '@renderer/data/queries/connections/connectionTree';
import { profilesQuery } from '@renderer/data/queries/connections/providerProfiles';
import { favoriteQueriesQuery } from '@renderer/data/queries/favoriteQueries';
import { CommandPalette } from '@renderer/features/commandPalette/index';

/**
 * The palette runs its navigation itself. The spy stands in for `navigateTo`, so a case sees which
 * row was chosen with which verb; `offersRow` stays real.
 */
const navigation = vi.hoisted(() => ({ spy: vi.fn() }));
vi.mock('@renderer/features/commandPalette/commandPalette.navigate', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@renderer/features/commandPalette/commandPalette.navigate')
  >()),
  navigateTo: (_env: unknown, result: unknown, action: unknown) => navigation.spy(result, action)
}));

const CONNECTIONS = [
  {
    id: 'c1',
    name: 'Local',
    color: '#22c55e',
    databases: [{ name: 'shop', collections: [{ name: 'users' }, { name: 'orders' }] }]
  }
];

/** Non-empty on purpose: an empty pin list gates nothing about the pin push. */
const PINNED = [{ connectionId: 'c1', dbName: 'shop', collectionName: 'users' }];

const FAVORITES = [
  {
    id: 'f1',
    name: 'Active Users',
    code: 'db.users.find({ active: true })',
    type: 'query',
    connectionId: 'c1',
    dbName: 'shop'
  }
];

const OPEN_TABS = [
  {
    id: 'ot1',
    type: 'query',
    title: 'users dashboard',
    data: { connectionId: 'c1', dbName: 'shop' },
    code: 'db.users.find({})',
    closedAt: null
  }
];

async function renderPalette(
  props: Partial<{
    open: boolean;
    onClose: () => void;
  }> = {}
) {
  const onClose = props.onClose ?? vi.fn();
  navigation.spy.mockReset();
  const onNavigate = navigation.spy;
  const { wrapper } = testHarness();
  const view = render(<CommandPalette open={props.open ?? true} onClose={onClose} />, { wrapper });
  // Both olas queries fetch synchronously at construction and resolve a microtask
  // later, so nothing is listed on the first painted frame.
  await act(async () => {});
  return { ...view, onClose, onNavigate };
}

const input = () => screen.getByTestId('command-palette-input');
const type = (value: string) => fireEvent.change(input(), { target: { value } });

/**
 * Row titles as the user reads them. A matched title is split across highlight
 * `<mark>`s, so `getByText` cannot see it — the same call
 * `commandPalette.view.client.test.tsx` makes.
 */
const rowTitles = (): string[] =>
  Array.from(
    screen.getByTestId('command-palette-results').querySelectorAll('.command-palette-item-title')
  ).map((el) => el.textContent ?? '');

/** The pin star the view renders for `result.isPinned`. */
const pinnedBadges = (): number =>
  screen.getByTestId('command-palette-results').querySelectorAll('.command-palette-item-badge')
    .length;

/** cmdk fires `onSelect` off the row element, not off the text inside it. */
const clickRow = (label: string) => {
  const row = Array.from(
    screen.getByTestId('command-palette-results').querySelectorAll('[cmdk-item]')
  ).find((el) => el.querySelector('.command-palette-item-title')?.textContent === label);
  if (!row) throw new Error(`no result row for "${label}" — have: ${rowTitles().join(', ')}`);
  fireEvent.click(row);
};

/** Stands in for the impl `ServiceBridge` registers from `useShowTip()`. */
const showTip = vi.fn((_key: string) => {});

beforeEach(() => {
  // Module-level service slots outlive a render, so reset them.
  __resetServicesForTest();
  showTip.mockClear();
  // Registered for every case, not just the tip one: `ServiceBridge` mounts long
  // before the palette opens, so an unregistered dispatch is not the app's shape (and
  // its `dropped()` warn would reach the logger's tRPC call).
  registerTipsService({ show: showTip });
  stores.connections.set(CONNECTIONS);
  stores.pinned.set(PINNED);
  stores.favorites.set(FAVORITES);
  stores.openTabs = OPEN_TABS;
  stores.closedTabs = [];
});

afterEach(() => {
  __resetServicesForTest();
});

describe('CommandPalette bridge — the palette renders and dispatches its tip', () => {
  it('mounts open and asks TipProvider for the command-palette tip', async () => {
    // The whole `deps.tips` path end to end: `createAppRoot` → `tipsService` → the
    // registered impl. Nothing else in the repo exercises it.
    await renderPalette();

    expect(screen.getByTestId('command-palette')).toBeInTheDocument();
    expect(showTip).toHaveBeenCalledTimes(1);
    expect(showTip).toHaveBeenCalledWith('command-palette');
  });

  it('renders nothing while `open` is false', async () => {
    // Fails if the bridge hardcodes `isOpen: true` instead of forwarding the prop.
    await renderPalette({ open: false });
    expect(screen.queryByTestId('command-palette')).not.toBeInTheDocument();
  });

  it('starts in recents mode with the open tab listed', async () => {
    // The open tab comes from the olas `tab.search` query, so this also proves the
    // query file's constants reach the fetcher.
    await renderPalette();
    expect(rowTitles()).toContain('users dashboard');
  });
});

describe('CommandPalette bridge — typing reaches the results', () => {
  it('filters to matching groups and shows the pills', async () => {
    // Fails with `use(api.search)` or its memo dep removed: the controller updates and
    // nothing re-renders.
    await renderPalette();

    type('orders');

    expect(input()).toHaveValue('orders');
    // `orders` is no pin: it comes from the catalog read (`listCachedResources`), which answers
    // after an import of its fixture. Under a full run's load that can come after the first frame,
    // so wait for the row.
    await waitFor(() => expect(rowTitles()).toContain('orders'));
    expect(screen.getByTestId('command-palette-pills')).toBeInTheDocument();
    // "users dashboard" does not contain the subsequence "orders".
    expect(rowTitles()).not.toContain('users dashboard');
  });

  it('narrows to one category when a pill is clicked', async () => {
    await renderPalette();
    type('users');
    expect(rowTitles()).toContain('users dashboard');
    const pills = within(screen.getByTestId('command-palette-pills'));

    fireEvent.click(pills.getByText('Objects'));

    expect(rowTitles()).toEqual(['users']);
  });

  it('shows a keystroke that changes nothing else, and keeps the filter', async () => {
    // A trailing space is the one keystroke where **only** `search` moves: the trimmed term is
    // unchanged, so every other computed dedupes and holds its identity. So it gates two things
    // nothing else does: `use(api.search)` plus its `useMemo` dependency (drop either and the space
    // never appears in the input), and the trimmed-comparison in `setSearch` (drop it and the pill
    // clears).
    await renderPalette();
    type('users');
    const pills = within(screen.getByTestId('command-palette-pills'));
    fireEvent.click(pills.getByText('Objects'));

    type('users ');

    expect(input()).toHaveValue('users ');
    expect(rowTitles()).toEqual(['users']);
  });
});

describe('CommandPalette bridge — the olas reads reaching the view', () => {
  it('picks up cached rows that resolve after mount', async () => {
    // The memo-boundary case: the data has to move through the bridge's `useMemo` for the
    // `memo()`-wrapped view to re-render. Fails if `searchableItems` stops tracking the
    // subscription: the palette would then never list a collection. They are olas reads (the
    // profiles and the cached rows), so the arrival is a refetch (set the store, then invalidate),
    // like the favorites and pinned cases below.
    stores.connections.set(undefined);
    await renderPalette();
    type('users');
    expect(rowTitles()).not.toContain('users');

    await act(async () => {
      stores.connections.set(CONNECTIONS);
      await profilesQuery.invalidate();
      await cachedResourcesQuery.invalidate();
    });

    expect(rowTitles()).toContain('users');
  });

  it('picks up favorites that resolve after mount', async () => {
    stores.favorites.set(undefined);
    await renderPalette();
    type('active');
    expect(rowTitles()).not.toContain('Active Users');

    // `favoriteQueries.getAll` is olas: a new list arrives via a refetch.
    await act(async () => {
      stores.favorites.set(FAVORITES);
      await favoriteQueriesQuery.invalidate();
    });

    expect(rowTitles()).toContain('Active Users');
  });

  it('stars a pinned collection, before and after the pin list resolves', async () => {
    // `listPins` is olas; `isPinned` reaches the DOM as this star and as a +5 ranking boost, and
    // the star is the observable half. A new pin list arrives via a refetch of the olas entry (set
    // the store, then invalidate).
    stores.pinned.set(undefined);
    await renderPalette();
    type('users');
    const pills = within(screen.getByTestId('command-palette-pills'));
    fireEvent.click(pills.getByText('Objects'));
    expect(rowTitles()).toEqual(['users']);
    expect(pinnedBadges()).toBe(0);

    await act(async () => {
      stores.pinned.set(PINNED);
      await pinnedCollectionsQuery.invalidate();
    });

    expect(pinnedBadges()).toBe(1);
  });
});

describe('CommandPalette bridge — the pushed callbacks', () => {
  it('navigates and closes when a row is chosen', async () => {
    const { onNavigate, onClose } = await renderPalette();

    clickRow('users dashboard');

    expect(onNavigate).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'openTab', tabId: 'ot1' }),
      'primary'
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes through the callback App re-created while the palette was open', async () => {
    // The mirror of the case above, and the only gate on `onClose`'s `[api, onClose]` dependency.
    // App's `onCloseCommand` identity is stable today (a `useCallback` over a bare `useState`
    // setter), so this guards the shape rather than a live bug. Escape is the palette's own close
    // path.
    const first = vi.fn(() => {});
    const second = vi.fn(() => {});
    const { rerender } = await renderPalette({ onClose: first });

    rerender(<CommandPalette open onClose={second} />);
    fireEvent.keyDown(screen.getByTestId('command-palette'), { key: 'Escape' });

    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});
