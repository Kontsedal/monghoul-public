import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { createProviderGrid } from '@renderer/features/sqlQuery/grid/providerQuery.grid';
import { ProviderResultGrid } from '@renderer/features/sqlQuery/grid/providerResultGrid';
import { createResultMenus } from '@renderer/features/sqlQuery/menus/providerResult.menus';
import { createProviderReferences } from '@renderer/features/sqlQuery/providerQuery.references';
import { ReferenceLinksProvider } from '@renderer/results/components/references/referencePeek';
import type { RunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import type { RelationshipHint } from '@shared/databaseMap/databaseMap';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import type { SqlCell, SqlColumn, SqlResult } from '@shared/providers/sql/sqlResult';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The lookups in the SQL grid: MongoDB's link beside a key cell, MongoDB's header mark, and
 * MongoDB's peek, which names a row and every key column.
 */

vi.mock('@renderer/keybindings/useKeybindings', () => ({
  useKeybindings: () => ({ getKeys: () => [], registerCommand: () => () => {} })
}));
vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: (options: { count: number; estimateSize: (index: number) => number }) => ({
    getVirtualItems: () =>
      Array.from({ length: options.count }, (_, index) => ({
        index,
        key: index,
        size: options.estimateSize(index),
        start: index * 26
      })),
    getTotalSize: () => options.count * 26,
    measure: () => {},
    scrollToIndex: () => {},
    getOffsetForIndex: () => [0, 'auto'] as const
  })
}));

const HINT: RelationshipHint = {
  id: 'catalog:sales.orders:orders_customer_fk',
  source: { collection: 'sales.orders', path: 'customer_id', columns: ['customer_id', 'region'] },
  target: { collection: 'sales.customers', path: 'id', columns: ['id', 'region'] },
  shown: 'verified',
  summary: 'Declared foreign key orders_customer_fk.',
  many: false,
  as: 'customers'
};

const col = (ordinal: number, name: string, category: SqlColumn['category']) =>
  ({
    id: `c${ordinal}`,
    ordinal,
    name,
    typeOid: category === 'integer' ? 23 : 25,
    typeName: category === 'integer' ? 'int4' : 'text',
    format: 'postgres-text',
    category,
    source: { relationOid: '16384', attributeNumber: ordinal + 1 }
  }) as SqlColumn;

function resultOf(rows: SqlCell[][]): SqlResult {
  return {
    version: 1,
    providerId: 'postgresql',
    operationId: 'op-1',
    requestDigest: 'd',
    status: 'success',
    executedAt: 'x',
    executionTimeMs: 1,
    connectionTimeMs: 1,
    resultLimit: 1000,
    statementClass: 'read',
    payload: {
      kind: 'tabular',
      columns: [
        col(0, 'id', 'integer'),
        col(1, 'customer_id', 'integer'),
        col(2, 'region', 'text')
      ],
      rows,
      completeness: {
        rowsComplete: true,
        valuesComplete: true,
        reason: 'complete',
        continuation: null,
        rerunRequired: false
      }
    }
  };
}

async function mount(rows: SqlCell[][], hints: RelationshipHint[] = [HINT]) {
  const result = resultOf(rows);
  const follow = vi.fn(
    async (): Promise<{ document: Record<string, unknown>; ms: number; json?: string[] }> => ({
      document: { id: 7, region: 'eu', name: 'Lena' },
      ms: 3
    })
  );
  const writeText = vi.fn(async (_text: string) => {});
  const create = vi.fn(async (_input: unknown) => ({ id: 'draft-1' }));
  const tab = signal({
    table: { columnOrder: [], columnWidths: {}, pinnedColumns: [], pageSize: 50 },
    view: 'table'
  } as unknown as ProviderQueryTab);
  const host = defineController((ctx) => {
    const grid = createProviderGrid(ctx, {
      tabId: 't1',
      record: tab,
      result: signal(result),
      previous: signal(false),
      runs: { placed: signal(new Map()), execute: vi.fn() } as unknown as RunSubmissions
    });
    return {
      grid,
      menus: createResultMenus(ctx, {
        result: signal(result),
        grid,
        tabId: 't1',
        connectionId: signal('pg')
      }),
      references: createProviderReferences(ctx, {
        tabId: 't1',
        connectionId: signal<string | undefined>('pg'),
        database: signal<string | undefined>('shop'),
        result: signal(result)
      })
    };
  });
  const c = createTestController(host, {
    deps: {
      trpc: {
        providerTabs: {
          updateView: { mutate: async () => {} },
          create: { mutate: create },
          resultSources: {
            query: async () => ({
              c0: { collection: 'sales.orders', column: 'id' },
              c1: { collection: 'sales.orders', column: 'customer_id' },
              c2: { collection: 'sales.orders', column: 'region' }
            })
          }
        },
        databaseMap: {
          getHints: { query: async () => ({ relationships: hints }) },
          followReference: { query: follow }
        }
      },
      toast: { error: vi.fn(), success: vi.fn() },
      clipboard: { writeText },
      editorBuffer: { requestFocus: vi.fn() }
    } as never,
    props: undefined as never
  });
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
  render(
    <ReferenceLinksProvider links={c.api.references}>
      <ProviderResultGrid
        grid={c.api.grid}
        menus={c.api.menus}
        result={result}
        references={c.api.references}
      />
    </ReferenceLinksProvider>
  );
  return { follow, writeText, create };
}

/** Peek at row 1's customer through its link. */
async function peekRow1() {
  const link = within(screen.getByTestId('cell customer_id, row 1')).getByRole('button');
  await act(async () => {
    fireEvent.click(link);
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
  return screen.getByTestId('reference-peek');
}

describe('the lookups in the SQL grid', () => {
  it('a key cell links to its row; the header names the target; a NULL key has no link', async () => {
    const { follow } = await mount([
      ['1', '7', 'eu'],
      ['2', null, 'eu']
    ]);
    expect(screen.getByTestId('table-header-c1')).toHaveTextContent('→ sales.customers');
    expect(screen.getByTestId('table-header-c0')).not.toHaveTextContent('→');
    const first = screen.getByTestId('cell customer_id, row 1');
    const link = within(first).getByRole('button', {
      name: 'Show the referenced sales.customer'
    });
    expect(within(screen.getByTestId('cell customer_id, row 2')).queryByRole('button')).toBeNull();
    expect(within(screen.getByTestId('cell id, row 1')).queryByRole('button')).toBeNull();
    await act(async () => {
      fireEvent.click(link);
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(follow).toHaveBeenCalledWith(
      expect.objectContaining({ columns: ['id', 'region'], value: ['7', 'eu'] })
    );
    const peek = screen.getByTestId('reference-peek');
    expect(peek).toHaveTextContent('sales.customers');
    expect(peek).toHaveTextContent('by id, region');
    expect(within(peek).getByRole('button', { name: /Open row/ })).toBeInTheDocument();
    expect(within(peek).getByRole('button', { name: 'Copy the row' })).toBeInTheDocument();
  });

  it("a key cell's menu offers MongoDB's Show Referenced Row, which peeks", async () => {
    const { follow } = await mount([['1', '7', 'eu']]);
    fireEvent.contextMenu(screen.getByTestId('cell customer_id, row 1'));
    const show = await screen.findByRole('menuitem', { name: /Show Referenced Row/ });
    await act(async () => {
      fireEvent.click(show);
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(follow).toHaveBeenCalledWith(expect.objectContaining({ value: ['7', 'eu'] }));
    // A cell of a column that starts no key and is not named like one has no reference row.
    fireEvent.contextMenu(screen.getByTestId('cell region, row 1'));
    expect(
      screen.queryByRole('menuitem', { name: /Referenced|Confirm|Add Relationship/ })
    ).toBeNull();
  });

  it("the peek's actions: copy, Open row, Find references, close, Escape, and Retry", async () => {
    const { follow, writeText, create } = await mount([['1', '7', 'eu']]);
    let peek = await peekRow1();
    await act(async () => {
      fireEvent.click(within(peek).getByRole('button', { name: 'Copy the row' }));
    });
    expect(writeText.mock.calls[0]?.[0]).toContain('"name": "Lena"');
    await act(async () => {
      fireEvent.click(within(peek).getByRole('button', { name: /Open row/ }));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(screen.queryByTestId('reference-peek')).toBeNull();
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      title: 'customers',
      request: { schema: 'sales', text: expect.stringContaining('FROM "sales"."customers"') }
    });
    peek = await peekRow1();
    await act(async () => {
      fireEvent.click(within(peek).getByRole('button', { name: /Find references/ }));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(create.mock.calls[1]?.[0]).toMatchObject({
      request: { text: expect.stringContaining('FROM "sales"."orders"') }
    });
    peek = await peekRow1();
    fireEvent.click(within(peek).getByRole('button', { name: 'Close' }));
    expect(screen.queryByTestId('reference-peek')).toBeNull();
    await peekRow1();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('reference-peek')).toBeNull();
    // A read that fails shows the error with Retry, which reads again.
    follow.mockImplementationOnce(async () => {
      throw new Error('This login cannot read sales.customers.');
    });
    peek = await peekRow1();
    expect(peek).toHaveTextContent('This login cannot read sales.customers.');
    await act(async () => {
      fireEvent.click(within(peek).getByRole('button', { name: 'Retry' }));
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    expect(screen.getByTestId('reference-peek')).toHaveTextContent('Lena');
    // A press outside the peek closes it.
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('reference-peek')).toBeNull();
  });
});

describe('a JSON value in the SQL peek', () => {
  it("opens as MongoDB's peek opens an object, and Copy writes the server's text", async () => {
    const { follow, writeText } = await mount([['1', '7', 'eu']]);
    follow.mockImplementation(async () => ({
      document: {
        id: 7,
        profile: '{"tier": "gold", "tags": ["vip", "eu"], "credit": 12345678901234567890}',
        note: '{"plain": "text"}'
      },
      ms: 3,
      json: ['profile']
    }));
    const peek = await peekRow1();
    const tree = within(peek).getByTestId('peek-tree');
    const profile = within(tree).getByRole('button', { name: /profile/ });
    expect(profile).toHaveAttribute('aria-expanded', 'false');
    // A text column that holds JSON stays a string, as in the grid.
    expect(within(tree).queryByRole('button', { name: /note/ })).toBeNull();
    fireEvent.click(profile);
    expect(profile).toHaveAttribute('aria-expanded', 'true');
    expect(tree).toHaveTextContent('gold');
    expect(tree).toHaveTextContent('12345678901234567890');
    fireEvent.click(within(tree).getByRole('button', { name: /tags/ }));
    expect(tree).toHaveTextContent('vip');
    await act(async () => {
      fireEvent.click(within(peek).getByRole('button', { name: 'Copy the row' }));
    });
    expect(writeText.mock.lastCall?.[0]).toContain('"profile": "{\\"tier\\": \\"gold\\"');
  });
  it('a JSON column that a line starts with links from its own row, open or not', async () => {
    const PROFILE: RelationshipHint = {
      id: 'catalog:sales.customers:customers_profile_fk',
      source: { collection: 'sales.customers', path: 'profile', columns: ['profile'] },
      target: { collection: 'sales.profiles', path: 'doc', columns: ['doc'] },
      shown: 'verified',
      summary: 'Declared foreign key customers_profile_fk.',
      many: false,
      as: 'profiles'
    };
    const { follow } = await mount([['1', '7', 'eu']], [HINT, PROFILE]);
    const text = '{"tier": "gold", "tags": ["vip"]}';
    follow.mockImplementation(async () => ({
      document: { id: 7, profile: text },
      ms: 3,
      json: ['profile']
    }));
    const peek = await peekRow1();
    const tree = within(peek).getByTestId('peek-tree');
    expect(within(tree).getByRole('button', { name: 'profile' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    // One link, on the column's row; a value inside the JSON is no column.
    fireEvent.click(within(tree).getByRole('button', { name: 'profile' }));
    fireEvent.click(within(tree).getByRole('button', { name: 'tags' }));
    const links = within(tree).getAllByRole('button', {
      name: 'Show the referenced sales.profile'
    });
    expect(links).toHaveLength(1);
    await act(async () => {
      fireEvent.click(links[0] as HTMLElement);
      for (let i = 0; i < 12; i++) await Promise.resolve();
    });
    // The key is the server's text of the column, as Copy writes it.
    expect(follow).toHaveBeenLastCalledWith(
      expect.objectContaining({ collection: 'sales.profiles', columns: ['doc'], value: text })
    );
  });
});
