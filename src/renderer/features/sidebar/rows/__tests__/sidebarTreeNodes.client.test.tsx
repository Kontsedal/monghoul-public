/**
 * `buildTreeNodes` with `extras`: the refresh buttons, the status lines, the connection's icon
 * state and the sticky levels. Each tree is drawn by `toTreeNodes`, as the bridge draws it, so a
 * case reads what the row shows.
 *
 * Without `extras` the tree is the plain one, and the first case pins that, because
 * `sidebar.controller.client.test.ts` and the stories build trees both ways.
 */

import type { TreeNode } from '@renderer/components/tree';
import { highlightLabel } from '@renderer/features/sidebar/rows/sidebar.treeRows';
import { toTreeNodes } from '@renderer/features/sidebar/rows/sidebarTreeNodes';
import {
  buildTreeNodes as buildRows,
  type TreeRowActions,
  type TreeRowExtras
} from '@renderer/features/sidebar/sidebar.helpers';
import { statusRowId } from '@renderer/features/sidebar/utils/treeIdHelpers';
import { encodeTreeId } from '@renderer/utils/treeIds';
import { OIDC_SIGN_IN_REQUIRED_TEXT } from '@shared/oidcSignIn';
import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement } from 'react';
import {
  MdErrorOutline,
  MdFolder,
  MdFolderOpen,
  MdKey,
  MdList,
  MdSchema,
  MdShield,
  MdTableChart
} from 'react-icons/md';
import { SiMongodb } from 'react-icons/si';
import { describe, expect, it, vi } from 'vitest';

const CONN = 'c1';
const CONN_ID = encodeTreeId('connection', CONN);
const DB_ID = encodeTreeId('db', CONN, 'shop');
const COLL_ID = encodeTreeId('collection', CONN, 'shop', 'orders');

const connection = (databases: any[], extra: Record<string, unknown> = {}) => ({
  id: CONN,
  name: 'Local',
  uri: 'mongodb://x',
  databases,
  ...extra
});
const SHOP = { name: 'shop', collections: [{ name: 'orders', indexes: [{ key: { _id: 1 } }] }] };

function extrasWith(overrides: Partial<TreeRowExtras> = {}): {
  extras: TreeRowExtras;
  actions: TreeRowActions;
} {
  const actions: TreeRowActions = {
    refresh: vi.fn(),
    connect: vi.fn(),
    editConnection: vi.fn(),
    createDatabase: vi.fn(),
    createCollection: vi.fn()
  };
  return {
    actions,
    extras: { checkedAt: {}, problems: {}, rowActions: actions, ...overrides }
  };
}

/** The logic's rows, drawn. */
function buildTreeNodes(...args: Parameters<typeof buildRows>) {
  const built = buildRows(...args);
  return { ...built, nodes: toTreeNodes(built.nodes) };
}

function build(connections: any[], extras?: TreeRowExtras, options: { search?: string } = {}) {
  return buildTreeNodes(
    connections,
    new Set(),
    options.search ?? '',
    [],
    {},
    undefined,
    null,
    extras
  );
}

const find = (nodes: TreeNode[], id: string): TreeNode | undefined => {
  for (const node of nodes) {
    if (node.id === id) return node;
    const found = node.children ? find(node.children, id) : undefined;
    if (found) return found;
  }
  return undefined;
};

/** Render one node's label and suffix, the parts a row draws beside its chevron. */
const renderRow = (node: TreeNode | undefined) =>
  render(
    <div>
      {node?.label}
      {node?.suffix}
    </div>
  );

describe('buildTreeNodes — without extras', () => {
  it('draws no refresh button and no status line', () => {
    const { nodes, statusActions } = build([connection([])]);

    expect(nodes[0]?.suffix).toBeUndefined();
    expect(nodes[0]?.children).toEqual([]);
    expect(statusActions.size).toBe(0);
  });
});

describe('buildTreeNodes — child rows', () => {
  const html = (node: TreeNode | undefined) => render(<div>{node?.icon}</div>).container.innerHTML;

  it('a collection named like a child row builds as a collection, with its own child rows', () => {
    const names = ['orders', 'x:schema', 'y:indexes', 'v:validation', 'z:index:0'];
    const shop = {
      name: 'shop',
      collections: names.map((name) => ({
        name,
        schema: { sampleSize: 1, analyzedAt: 'then', fields: [] },
        validation: { level: 'strict', action: 'error' },
        indexes: [{ name: '_id_', key: { _id: 1 } }]
      }))
    };
    const { nodes } = build([connection([shop])]);
    const ordersIcon = html(find(nodes, COLL_ID));

    for (const name of names) {
      const id = encodeTreeId('collection', CONN, 'shop', name);
      const node = find(nodes, id);
      expect(node?.expandable).toBe(true);
      expect(node?.title).toBe(name);
      expect(html(node)).toBe(ordersIcon);
      expect(node?.children?.map((child) => child.id)).toEqual([
        `indexes:${id}`,
        `schema:${id}`,
        `validation:${id}`
      ]);
      expect(node?.children?.[0]?.children?.map((child) => child.id)).toEqual([`index:_id_:${id}`]);
      // Each row has its kind's glyph.
      const glyph = (row: TreeNode | undefined) => (row?.icon as ReactElement | undefined)?.type;
      expect(glyph(node)).toBe(MdTableChart);
      expect(node?.children?.map(glyph)).toEqual([MdList, MdSchema, MdShield]);
      expect(glyph(node?.children?.[0]?.children?.[0])).toBe(MdKey);
    }
  });
});

describe('buildTreeNodes — the refresh button', () => {
  it('sits on connection, database, collection and indexes rows', () => {
    const { extras } = extrasWith();
    const { nodes } = build([connection([SHOP])], extras);

    for (const id of [CONN_ID, DB_ID, COLL_ID, `indexes:${COLL_ID}`]) {
      renderRow(find(nodes, id));
      expect(screen.getByTestId(`tree-refresh-${id}`)).toBeInTheDocument();
    }
  });

  it('refreshes its own row, and does not click the row under it', () => {
    const { extras, actions } = extrasWith();
    const { nodes } = build([connection([SHOP])], extras);
    const onRowClick = vi.fn();
    // A click listener standing in for the tree row the button sits in.
    render(<div onClick={onRowClick}>{find(nodes, DB_ID)?.suffix}</div>);

    fireEvent.click(screen.getByTestId(`tree-refresh-${DB_ID}`));

    expect(actions.refresh).toHaveBeenCalledWith(DB_ID);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('says when the list was last checked, and what a connection with no client will do', () => {
    const at = new Date(2026, 8, 26, 14, 5).getTime();
    const { extras } = extrasWith({ checkedAt: { [DB_ID]: at } });
    const { nodes } = build([connection([SHOP])], extras);

    renderRow(find(nodes, DB_ID));
    renderRow(find(nodes, CONN_ID));

    expect(screen.getByTestId(`tree-refresh-${DB_ID}`).getAttribute('title')).toMatch(
      /^Refresh collections · last checked .*05/
    );
    expect(screen.getByTestId(`tree-refresh-${CONN_ID}`)).toHaveAttribute(
      'title',
      'Connect and refresh databases'
    );
  });

  it('spins while the row is busy, and the row keeps its icon', () => {
    const { extras } = extrasWith();
    const result = buildTreeNodes(
      [connection([SHOP])],
      new Set([DB_ID]),
      '',
      [],
      {},
      undefined,
      null,
      extras
    );
    const db = find(result.nodes, DB_ID);
    renderRow(db);

    expect(screen.getByTestId(`tree-refresh-${DB_ID}`)).toHaveAttribute('data-busy', 'true');
    // The icon is the database glyph, not a spinner: `renderIcon` got `isLoading` false.
    expect((db!.icon as ReactElement).type).not.toBe('span');
  });
});

describe('buildTreeNodes — the connection’s state', () => {
  it("draws the engine's logo with a dot for a pooled client and none otherwise, at full contrast", () => {
    const { extras } = extrasWith();
    const online = buildTreeNodes(
      [connection([])],
      new Set(),
      '',
      [],
      { [CONN]: 'online' },
      undefined,
      null,
      extras
    );
    const offline = build([connection([])], extras);

    const { container: open } = render(online.nodes[0]!.icon);
    expect(open.querySelector('svg')).not.toBeNull();
    expect(open.querySelector('[data-testid="connection-open-dot"]')).not.toBeNull();
    const { container: closed } = render(offline.nodes[0]!.icon);
    expect(closed.querySelector('svg')).not.toBeNull();
    expect(closed.querySelector('[data-testid="connection-open-dot"]')).toBeNull();
    // The drawn path is MongoDB's logo, not a link icon.
    const logo = render(<SiMongodb />)
      .container.querySelector('path')
      ?.getAttribute('d');
    expect(closed.querySelector('path')?.getAttribute('d')).toBe(logo);
    renderRow(offline.nodes[0]);
    expect(screen.getByText(', not connected')).toBeInTheDocument();
    expect(document.querySelector('[style*="opacity"]')).toBeNull();
  });
});

describe('buildTreeNodes — status lines', () => {
  const lineOf = (nodes: TreeNode[], parentId: string) =>
    find(nodes, parentId)?.children?.find((child) => child.id === statusRowId(parentId));

  it('says nothing for an empty list that was never checked', () => {
    const { extras } = extrasWith();
    expect(lineOf(build([connection([])], extras).nodes, CONN_ID)).toBeUndefined();
  });

  it('says an empty list is empty once it was checked, with a Create action first', () => {
    const { extras, actions } = extrasWith({
      checkedAt: { [DB_ID]: Date.now() }
    });
    const { nodes, statusActions } = build(
      [connection([{ name: 'shop', collections: [] }])],
      extras
    );

    renderRow(lineOf(nodes, DB_ID));
    expect(screen.getByText('No collections')).toBeInTheDocument();
    statusActions.get(statusRowId(DB_ID))?.();
    expect(actions.createCollection).toHaveBeenCalledWith(CONN, 'shop');
  });

  it('says the filter hides a whole list, instead of drawing nothing under it', () => {
    const { extras } = extrasWith();
    const { nodes } = build(
      [
        connection(
          [
            {
              name: 'shop',
              collections: [{ name: 'orders' }, { name: 'users' }]
            }
          ],
          { collectionFilterMode: 'allow', filteredCollections: ['nothing'] }
        )
      ],
      extras
    );

    renderRow(lineOf(nodes, DB_ID));
    expect(screen.getByText('All 2 collections are hidden by the filter')).toBeInTheDocument();
    // The links are `aria-hidden` mouse shortcuts (Enter runs the first), so find it by text.
    // One short word, with the full phrase as its tooltip, so it fits a narrow sidebar.
    // Edit opens the connection form at what the tree shows.
    expect(screen.getByText('Edit')).toHaveAttribute('title', 'Edit what the tree shows');
  });

  it('shows a failed first load as an error with Retry first, and the reason', () => {
    const { extras, actions } = extrasWith({
      problems: { [CONN_ID]: { message: 'connect ECONNREFUSED', at: 1 } }
    });
    const { nodes, statusActions } = build([connection([])], extras);

    renderRow(lineOf(nodes, CONN_ID));
    expect(screen.getByText('Couldn’t load databases')).toBeInTheDocument();
    expect(screen.getByText(/ECONNREFUSED/)).toBeInTheDocument();
    statusActions.get(statusRowId(CONN_ID))?.();
    expect(actions.refresh).toHaveBeenCalledWith(CONN_ID);
  });

  it('a list that needs an OIDC sign-in says so once, and Sign in runs Connect', () => {
    const { extras, actions } = extrasWith({
      problems: { [CONN_ID]: { message: OIDC_SIGN_IN_REQUIRED_TEXT, at: 1 } }
    });
    const { nodes, statusActions } = build([connection([])], extras);

    renderRow(lineOf(nodes, CONN_ID));
    expect(screen.getByText('Not signed in')).toBeInTheDocument();
    expect(screen.getByText(new RegExp(OIDC_SIGN_IN_REQUIRED_TEXT.slice(0, 40)))).toBeTruthy();
    expect(screen.getByText('Sign in')).toHaveAttribute('title', 'Sign in in your browser');
    expect(screen.queryByText('Retry')).toBeNull();
    statusActions.get(statusRowId(CONN_ID))?.();
    expect(actions.connect).toHaveBeenCalledWith(CONN);
    expect(actions.refresh).not.toHaveBeenCalled();
  });

  it('keeps the saved rows under a failed re-check, and says they are the saved list', () => {
    const { extras } = extrasWith({
      problems: { [DB_ID]: { message: 'timed out', at: 1 } }
    });
    const db = find(build([connection([SHOP])], extras).nodes, DB_ID);

    expect(db?.children?.map((child) => child.id)).toEqual([statusRowId(DB_ID), COLL_ID]);
    renderRow(db?.children?.[0]);
    expect(screen.getByText('Couldn’t update. Showing the saved list.')).toBeInTheDocument();
  });

  it('draws no status line while the filter box is narrowing the tree', () => {
    const { extras } = extrasWith({
      problems: { [DB_ID]: { message: 'timed out', at: 1 } }
    });
    const { nodes, statusActions } = build([connection([SHOP])], extras, { search: 'ord' });

    expect(lineOf(nodes, DB_ID)).toBeUndefined();
    expect(statusActions.size).toBe(0);
  });
});

describe('buildTreeNodes — sticky levels', () => {
  it('sticks connections and databases by kind, and never a folder', () => {
    const { nodes } = buildTreeNodes([connection([SHOP])], new Set(), '', [
      { id: 'f1', nodeType: 'folder', name: 'Remote', parentId: null, sortOrder: 0 },
      { id: 'n1', nodeType: 'connection', itemId: CONN, parentId: 'f1', sortOrder: 0 }
    ]);

    expect(find(nodes, 'folder:f1')?.stickyLevel).toBeNull();
    expect(find(nodes, CONN_ID)?.stickyLevel).toBe(0);
    expect(find(nodes, DB_ID)?.stickyLevel).toBe(1);
  });
});

describe('highlightLabel', () => {
  it('marks the match with a shadow, so no padding opens a gap inside the word', () => {
    render(<span>{highlightLabel('orders', 'ord')}</span>);
    const mark = screen.getByText('ord');

    expect(mark.style.padding).toBe('');
    expect(mark.style.boxShadow).not.toBe('');
  });
});

describe('toTreeNodes — what each row draws', () => {
  const glyphs = (node: TreeNode | undefined) =>
    render(<div>{node?.icon}</div>).container.querySelectorAll('svg').length;

  it('draws a shield over a protected scope, and over nothing else', () => {
    const collectionOnly = build([
      connection([SHOP], { writeProtection: { enabled: true, protectedCollections: ['orders'] } })
    ]).nodes;
    expect(glyphs(find(collectionOnly, COLL_ID))).toBe(2);
    expect(glyphs(find(collectionOnly, DB_ID))).toBe(1);
    expect(glyphs(find(collectionOnly, CONN_ID))).toBe(1);

    const everything = build([connection([SHOP], { writeProtection: { enabled: true } })]).nodes;
    expect(glyphs(find(everything, CONN_ID))).toBe(2);
    expect(glyphs(find(everything, DB_ID))).toBe(2);
  });

  it("draws an indexes row's count, and an index name in its own small label", () => {
    const shop = {
      name: 'shop',
      collections: [{ name: 'orders', indexes: [{ name: 'status_1', key: { status: 1 } }] }]
    };
    const { nodes } = build([connection([shop])]);
    renderRow(find(nodes, `indexes:${COLL_ID}`));
    expect(screen.getByText('1')).toHaveClass('tabular-nums');

    renderRow(find(nodes, `indexes:${COLL_ID}`)?.children?.[0]);
    expect(screen.getByText('status_1')).toHaveClass('text-11');
  });

  it("draws a collection's validation level and action", () => {
    const shop = {
      name: 'shop',
      collections: [{ name: 'orders', validation: { level: 'moderate', action: 'warn' } }]
    };
    renderRow(find(build([connection([shop])]).nodes, `validation:${COLL_ID}`));
    expect(screen.getByText('moderate')).toBeInTheDocument();
    expect(screen.getByText('warn')).toBeInTheDocument();
  });

  it('marks the filter match in a collection name', () => {
    const { nodes } = build([connection([SHOP])], undefined, { search: 'or' });
    renderRow(find(nodes, COLL_ID));
    expect(screen.getByText('or').style.boxShadow).not.toBe('');
  });

  it('marks the filter match in a database name', () => {
    const { nodes } = build([connection([SHOP])], undefined, { search: 'sho' });
    renderRow(find(nodes, DB_ID));
    expect(screen.getByText('sho').style.boxShadow).not.toBe('');
  });

  it('says an online connection is connected, for a screen reader', () => {
    const online = buildTreeNodes([connection([])], new Set(), '', [], { [CONN]: 'online' });
    renderRow(online.nodes[0]);
    expect(screen.getByText(', connected')).toHaveClass('sr-only');
  });

  it("keeps the focused refresh button when an indexes row's count arrives", () => {
    const { extras } = extrasWith();
    const indexesRow = (indexes: { name: string; key: Record<string, 1> }[]) =>
      find(
        build([connection([{ name: 'shop', collections: [{ name: 'orders', indexes }] }])], extras)
          .nodes,
        `indexes:${COLL_ID}`
      );
    const view = render(<div>{indexesRow([])?.suffix}</div>);
    const button = screen.getByTestId(`tree-refresh-indexes:${COLL_ID}`);
    button.focus();

    view.rerender(<div>{indexesRow([{ name: '_id_', key: { _id: 1 } }])?.suffix}</div>);

    expect(screen.getByTestId(`tree-refresh-indexes:${COLL_ID}`)).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('draws a failed list with the error icon, and a note with none', () => {
    const failed = extrasWith({ problems: { [CONN_ID]: { message: 'refused', at: 1 } } });
    const failedLine = find(build([connection([])], failed.extras).nodes, CONN_ID)?.children?.[0];
    expect((failedLine!.icon as ReactElement).type).toBe(MdErrorOutline);

    const empty = extrasWith({ checkedAt: { [DB_ID]: 1 } });
    const db = find(
      build([connection([{ name: 'shop', collections: [] }])], empty.extras).nodes,
      DB_ID
    );
    expect(db?.children?.[0]?.icon).toBeUndefined();
  });

  it("draws each icon in its connection's colour", () => {
    const { nodes } = build([connection([SHOP], { color: '#ff0000' })]);
    for (const id of [CONN_ID, DB_ID, COLL_ID]) {
      const svg = render(<div>{find(nodes, id)?.icon}</div>).container.querySelector('svg');
      expect(svg?.getAttribute('style') ?? '').toMatch(/#ff0000|255, 0, 0/i);
    }
  });

  it('draws the validation level before its action', () => {
    const shop = {
      name: 'shop',
      collections: [{ name: 'orders', validation: { level: 'strict', action: 'warn' } }]
    };
    const { container } = renderRow(
      find(build([connection([shop])]).nodes, `validation:${COLL_ID}`)
    );
    expect(container.textContent).toBe('validationstrict·warn');
  });

  it('draws no count on an indexes row with no index', () => {
    const { extras } = extrasWith();
    const shop = { name: 'shop', collections: [{ name: 'orders', indexes: [] }] };
    renderRow(find(build([connection([shop])], extras).nodes, `indexes:${COLL_ID}`));
    expect(screen.queryByText('0')).toBeNull();
  });

  it("marks the filter match in a connection's name", () => {
    renderRow(build([connection([])], undefined, { search: 'loc' }).nodes[0]);
    expect(screen.getByText('Loc').style.boxShadow).not.toBe('');
  });

  it('spins an index row while its index loads', () => {
    const shop = {
      name: 'shop',
      collections: [{ name: 'orders', indexes: [{ name: '_id_', key: { _id: 1 } }] }]
    };
    const indexId = `index:_id_:${COLL_ID}`;
    const { nodes } = buildTreeNodes([connection([shop])], new Set([indexId]));
    expect((find(nodes, indexId)!.icon as ReactElement).type).toBe('span');
  });

  it('says connected or not on a connection row only', () => {
    renderRow(find(build([connection([SHOP])]).nodes, DB_ID));
    expect(screen.queryByText(/connected/)).toBeNull();
  });

  it("marks a status line with its list's row id", () => {
    const { extras } = extrasWith({ checkedAt: { [DB_ID]: 1 } });
    const db = find(build([connection([{ name: 'shop', collections: [] }])], extras).nodes, DB_ID);
    renderRow(db?.children?.[0]);
    expect(screen.getByTestId(`tree-status-${DB_ID}`)).toHaveTextContent('No collections');
  });

  describe('a folder', () => {
    const FOLDERS = [
      { id: 'f1', nodeType: 'folder', name: 'Remote', parentId: null, sortOrder: 0 },
      {
        id: 'f2',
        nodeType: 'folder',
        name: 'Old',
        parentId: null,
        sortOrder: 1,
        isCollapsed: true
      }
    ];
    const folderActions = () => ({
      onRenameFolder: vi.fn(),
      onCommitRenameFolder: vi.fn(),
      onCancelRenameFolder: vi.fn(),
      onRemoveFolder: vi.fn(),
      onCreateSubfolder: vi.fn()
    });
    const withFolders = (
      actions?: ReturnType<typeof folderActions>,
      editing: string | null = null
    ) => buildTreeNodes([], new Set(), '', FOLDERS, {}, actions, editing).nodes;

    it('draws an open folder open and a collapsed one closed', () => {
      const nodes = withFolders();
      expect((find(nodes, 'folder:f1')!.icon as ReactElement).type).toBe(MdFolderOpen);
      expect((find(nodes, 'folder:f2')!.icon as ReactElement).type).toBe(MdFolder);
    });

    it('offers its three buttons, each on its own folder', () => {
      const actions = folderActions();
      renderRow(find(withFolders(actions), 'folder:f2'));

      fireEvent.click(screen.getByTitle('New subfolder'));
      fireEvent.click(screen.getByTitle('Rename folder'));
      fireEvent.click(screen.getByTitle('Delete folder'));

      expect(actions.onCreateSubfolder).toHaveBeenCalledWith('f2');
      expect(actions.onRenameFolder).toHaveBeenCalledWith('f2');
      expect(actions.onRemoveFolder).toHaveBeenCalledWith('f2');
    });

    it('draws no buttons without folder actions', () => {
      renderRow(find(withFolders(), 'folder:f1'));
      expect(screen.queryByTitle('Rename folder')).toBeNull();
    });

    it('edits its name in place: Enter commits a new name, Escape cancels', () => {
      const actions = folderActions();
      const nodes = withFolders(actions, 'f1');
      const { unmount } = renderRow(find(nodes, 'folder:f1'));
      const input = screen.getByDisplayValue('Remote');
      fireEvent.keyDown(input, { key: 'Escape' });
      expect(actions.onCancelRenameFolder).toHaveBeenCalledTimes(1);
      unmount();

      renderRow(find(withFolders(actions, 'f1'), 'folder:f1'));
      const again = screen.getByDisplayValue('Remote');
      fireEvent.change(again, { target: { value: 'Remote EU' } });
      fireEvent.keyDown(again, { key: 'Enter' });
      expect(actions.onCommitRenameFolder).toHaveBeenCalledWith('f1', 'Remote EU');
    });
  });
});
