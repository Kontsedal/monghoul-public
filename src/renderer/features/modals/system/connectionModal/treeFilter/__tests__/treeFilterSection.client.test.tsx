import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createTreeFilterEditor } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.editor';
import { TREE_FILTER_ENGINES } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.rows';
import type { TreeFilterSource } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilter.sources';
import { TreeFilterBound } from '@renderer/features/modals/system/connectionModal/treeFilter/treeFilterBound';
import type { TreeFilter } from '@shared/tree/treeChildFilters';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The tree select as the connection form draws it, over the real editor: a row's checkbox, the
 * menus of the connection, a container and a name, Add a Name, the search, Show more and Retry
 * each send the right change to the filter or the server.
 */

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

/** `shop` holds 105 collections, more than one page; listing `admin` fails once. */
const MANY = Array.from({ length: 105 }, (_, i) => `c${String(i).padStart(3, '0')}`);
const SERVER: Record<string, string[]> = { '[]': ['shop', 'admin'], '["shop"]': MANY };

let mounted: { dispose: () => void } | null = null;
afterEach(() => {
  mounted?.dispose();
  mounted = null;
});

async function mount(initial: TreeFilter = {}) {
  const filter = signal<TreeFilter>(initial);
  let adminFails = true;
  const source: TreeFilterSource = {
    read: vi.fn(async (path: readonly string[]) => (path.length === 0 ? SERVER['[]'] : undefined)),
    list: vi.fn(async (path: readonly string[]) => {
      if (path[0] === 'admin' && adminFails) {
        adminFails = false;
        throw new Error('not authorized on admin');
      }
      return SERVER[JSON.stringify(path)] ?? [];
    })
  };
  const c = createTestController(
    defineController((ctx) =>
      createTreeFilterEditor(ctx, {
        engine: TREE_FILTER_ENGINES.mongodb,
        connectionId: 'm1',
        filter,
        setFilter: (next) => filter.set(next),
        source
      })
    ),
    {
      deps: {
        trpc: {
          connectionTree: {
            getConnectionStatuses: { query: async () => ({ m1: 'online' }) }
          }
        }
      } as never,
      props: undefined as never
    }
  );
  mounted = c;
  render(<TreeFilterBound editor={c.api} />);
  await flush();
  return { editor: c.api, filter, source };
}

const rowOf = (name: string) => {
  const label = within(screen.getByTestId('tree-filter-tree')).getByTitle(name);
  const row = label.closest('[role="treeitem"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no row ${name}`);
  return row;
};
const click = async (element: Element) => {
  await act(async () => {
    fireEvent.click(element);
  });
};
/** A row of the open menu by its words: an action, or a choice of the radio pair. */
const menuItem = (name: string) => {
  const found = ['menuitem', 'menuitemradio']
    .flatMap((role) => screen.queryAllByRole(role, { name }))
    .at(0);
  if (!found) throw new Error(`no menu row ${name}`);
  return found;
};

describe('the tree select of the connection form', () => {
  it("a row's click hides the database, and a second click shows it again", async () => {
    const { filter } = await mount();
    expect(rowOf('admin').getAttribute('aria-checked')).toBe('true');
    await click(rowOf('admin'));
    expect(filter.peek().filteredDatabases).toEqual(['admin']);
    expect(rowOf('admin').getAttribute('aria-checked')).toBe('false');
    await click(rowOf('admin'));
    expect(filter.peek().filteredDatabases ?? []).toEqual([]);
  });

  it("the connection's menu sets what new databases do, and hides them all", async () => {
    const { filter } = await mount();
    await click(screen.getByTestId('tree-filter-root-menu'));
    expect(menuItem('New databases show')).toHaveAttribute('aria-checked', 'true');
    await click(menuItem('Hide All'));
    expect(rowOf('shop').getAttribute('aria-checked')).toBe('false');
    expect(rowOf('admin').getAttribute('aria-checked')).toBe('false');
    await click(screen.getByTestId('tree-filter-root-menu'));
    await click(menuItem('New databases stay hidden'));
    expect(filter.peek().dbFilterMode).toBe('allow');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the mode field sets what new databases do', async () => {
    const { filter } = await mount();
    const mode = screen.getByLabelText('What new databases do');
    await act(async () => {
      fireEvent.click(mode);
    });
    await click(screen.getByRole('option', { name: 'New databases stay hidden' }));
    expect(filter.peek().dbFilterMode).toBe('allow');
  });

  it("a database's menu adds a collection by name, which then shows as not on the server", async () => {
    const { filter } = await mount();
    await act(async () => {
      fireEvent.contextMenu(rowOf('admin'), { clientX: 10, clientY: 20 });
    });
    await click(menuItem('Add a Name…'));
    await flush();
    const field = screen.getByLabelText('Add a collection by name');
    await act(async () => {
      fireEvent.change(field, { target: { value: 'audit' } });
    });
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(filter.peek().childFilters).toEqual([
      { path: ['admin'], mode: 'ignore', names: ['audit'] }
    ]);
    // The field stays for the next name; Escape closes it.
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText('Add a collection by name'), { key: 'Escape' });
    });
    expect(screen.queryByLabelText('Add a collection by name')).toBeNull();
  });

  it('a name the server does not list is removed from the filter by its menu or its button', async () => {
    const { filter } = await mount({ dbFilterMode: 'ignore', filteredDatabases: ['gone', 'old'] });
    await act(async () => {
      fireEvent.contextMenu(rowOf('gone'), { clientX: 10, clientY: 20 });
    });
    await click(menuItem('Remove from the Filter'));
    expect(filter.peek().filteredDatabases).toEqual(['old']);
    await click(screen.getByTestId('tree-filter-remove-old'));
    expect(filter.peek().filteredDatabases ?? []).toEqual([]);
  });

  it("a collection's menu hides it, and then offers to show it again", async () => {
    const { editor, filter } = await mount();
    await act(async () => {
      editor.toggleOpen(['shop']);
    });
    await flush();
    await act(async () => {
      fireEvent.contextMenu(rowOf('c001'), { clientX: 10, clientY: 20 });
    });
    await click(menuItem('Hide'));
    expect(filter.peek().childFilters).toEqual([
      { path: ['shop'], mode: 'ignore', names: ['c001'] }
    ]);
    await act(async () => {
      fireEvent.contextMenu(rowOf('c001'), { clientX: 10, clientY: 20 });
    });
    expect(menuItem('Show Again')).toBeInTheDocument();
  });

  it('a long list shows a page and a Show more row, which shows the rest', async () => {
    const { editor } = await mount();
    await act(async () => {
      editor.toggleOpen(['shop']);
    });
    await flush();
    expect(screen.queryByTitle('c104')).toBeNull();
    expect(screen.getByText('5 more')).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Show more' }));
    expect(screen.getByTitle('c104')).toBeInTheDocument();
    expect(screen.queryByText('5 more')).toBeNull();
  });

  it('a listing that failed says why, and Retry lists again', async () => {
    const { editor, source } = await mount();
    await act(async () => {
      editor.toggleOpen(['admin']);
    });
    await flush();
    expect(
      screen.getByText(/Could not list the collections\. not authorized on admin/)
    ).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'Retry' }));
    await flush();
    expect(source.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Could not list the collections/)).toBeNull();
  });

  it('the search keeps the rows whose names match', async () => {
    await mount();
    await act(async () => {
      fireEvent.change(screen.getByTestId('tree-filter-search'), { target: { value: 'adm' } });
    });
    expect(screen.queryByTitle('shop')).toBeNull();
    expect(screen.getByTitle('admin')).toBeInTheDocument();
  });

  it('a database typed in by name goes into the filter on Enter, and the field clears', async () => {
    const { filter } = await mount();
    const field = screen.getByLabelText('Add a database by name') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(field, { target: { value: 'reports' } });
    });
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(filter.peek().filteredDatabases).toEqual(['reports']);
    expect(field.value).toBe('');
    // An empty field adds nothing.
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(filter.peek().filteredDatabases).toEqual(['reports']);
  });

  it('a suggested database picked with the keys is added once', async () => {
    const { filter } = await mount();
    const field = screen.getByLabelText('Add a database by name') as HTMLInputElement;
    await act(async () => {
      fireEvent.change(field, { target: { value: 'sh' } });
    });
    await act(async () => {
      fireEvent.keyDown(field, { key: 'ArrowDown' });
    });
    await act(async () => {
      fireEvent.keyDown(field, { key: 'Enter' });
    });
    expect(filter.peek().filteredDatabases).toEqual(['shop']);
    expect(field.value).toBe('');
  });
});
