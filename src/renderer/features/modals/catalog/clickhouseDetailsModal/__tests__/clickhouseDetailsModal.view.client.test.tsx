import { signal } from '@kontsedal/olas-core';
import type { ClickhouseObjectLocator } from '@renderer/data/queries/catalog/clickhouseCatalog';
import { ClickhouseDetailsModal } from '@renderer/features/modals/catalog/clickhouseDetailsModal';
import { formatCount } from '@renderer/utils/formatters';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The ClickHouse details window: the SQL details frame with ClickHouse's header and sections. The
 * engine and its keys, the columns with their key marks, default, codec and comment, a skip index
 * section the login may not read, the projections, a dictionary's state and the definition;
 * Browse on, Refresh and Copy.
 */
const modal = vi.hoisted(() => ({ api: null as unknown }));
vi.mock('@renderer/workspace/modals/useModalApi', () => ({ useModalApi: () => modal.api }));
vi.mock('@renderer/workspace/modals/modalSystem', () => ({
  Modal: ({ title, children }: { title: string; children: React.ReactNode }) =>
    React.createElement('div', { role: 'dialog', 'aria-label': title }, children)
}));

const TABLE: ClickhouseObjectLocator = {
  version: 1,
  providerId: 'clickhouse',
  kind: 'table',
  database: 'events',
  name: 'hits'
};

const DESCRIBED = {
  providerId: 'clickhouse',
  locator: TABLE,
  kind: 'table',
  observedAt: 1,
  engine: 'MergeTree',
  engineFull: 'MergeTree PARTITION BY toYYYYMM(day) ORDER BY (kind, day)',
  comment: 'Page hits',
  keys: { partition: 'toYYYYMM(day)', sorting: 'kind, day', primary: 'kind, day', sampling: '' },
  totalRows: '1200',
  totalBytes: '4096',
  columns: [
    {
      name: 'day',
      type: 'Date',
      position: 1,
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: ['partition', 'sorting', 'primary']
    },
    {
      name: 'n',
      type: 'UInt64',
      position: 2,
      defaultKind: 'MATERIALIZED',
      defaultExpression: 'length(kind)',
      codec: 'CODEC(Delta(8), ZSTD(1))',
      comment: 'the length',
      keys: []
    }
  ],
  skipIndexes: { state: 'unavailable', reason: 'Not enough privileges' },
  projections: { state: 'available', rows: [{ name: 'p1', type: 'Normal', query: 'SELECT kind' }] },
  dictionary: null,
  definition: { text: 'CREATE TABLE events.hits', truncated: true },
  browse: { sql: 'SELECT * FROM `events`.`hits` LIMIT 100' }
} as unknown as ClickhouseObjectDescription;

function fakeApi(over: Record<string, unknown> = {}) {
  const api = {
    connectionName: 'Events',
    locator: TABLE,
    kindLabel: 'Table',
    name: signal('`events`.`hits`'),
    description: signal<unknown>(DESCRIBED),
    problem: signal<unknown>(null),
    loading: signal(false),
    refreshing: signal(false),
    browse: signal<unknown>({ state: 'available' }),
    refresh: vi.fn(),
    copyName: vi.fn(),
    openBrowse: vi.fn(),
    close: vi.fn(),
    ...over
  };
  modal.api = api;
  return api;
}

const renderModal = () =>
  render(<ClickhouseDetailsModal connectionId="ch1" connectionName="Events" locator={TABLE} />);

describe('the ClickHouse details window', () => {
  it('the header names the object, its engine, rows and bytes; the columns count in their section', () => {
    fakeApi();
    renderModal();
    expect(screen.getByRole('dialog', { name: 'Table details' })).toBeInTheDocument();
    const header = screen.getByTestId('clickhouse-details-header');
    expect(within(header).getByText('events.hits')).toBeInTheDocument();
    expect(within(header).getByText('MergeTree')).toBeInTheDocument();
    expect(header.textContent).not.toContain('2 columns');
    expect(header.textContent).toContain(`${formatCount(1200)} rows`);
    expect(header.textContent).toContain('4 KB');
  });

  it('the engine section shows the full engine and the keys it has', () => {
    fakeApi();
    renderModal();
    const engine = screen.getByTestId('clickhouse-details-engine');
    expect(engine.textContent).toContain(
      'MergeTree PARTITION BY toYYYYMM(day) ORDER BY (kind, day)'
    );
    expect(within(engine).getByText('Sorting key')).toBeInTheDocument();
    expect(within(engine).getByText('Partition key')).toBeInTheDocument();
    expect(within(engine).queryByText('Sampling key')).toBeNull();
    expect(within(engine).getByText('Page hits')).toBeInTheDocument();
  });

  it('the columns mark their keys and show the default, the codec and the comment', () => {
    fakeApi();
    renderModal();
    const columns = screen.getByTestId('clickhouse-details-columns');
    // The type takes the type palette's colour, as values do in the result views.
    expect(columns.querySelectorAll('.tree-type-badge').length).toBeGreaterThan(0);
    // The keys are words in Attributes, not badges; ClickHouse has no Null column.
    expect(columns).toHaveTextContent('NameTypeDefaultAttributes');
    expect(columns.textContent).toContain('primary key');
    expect(columns.textContent).toContain('partition key');
    expect(columns.textContent).toContain('MATERIALIZED');
    expect(columns.textContent).toContain('length(kind)');
    expect(columns.textContent).toContain('CODEC(Delta(8), ZSTD(1))');
    expect(columns.textContent).toContain('the length');
  });

  it('a section the login may not read shows its reason; the projections and the definition show', () => {
    fakeApi();
    renderModal();
    expect(screen.getByTestId('clickhouse-details-skip-indexes').textContent).toContain(
      'Unavailable: Not enough privileges'
    );
    expect(screen.getByTestId('clickhouse-details-projections').textContent).toContain(
      'SELECT kind'
    );
    // The definition is its own tab.
    expect(screen.queryByTestId('clickhouse-details-definition')).toBeNull();
    fireEvent.click(screen.getByTestId('clickhouse-details-tab-definition'));
    expect(screen.queryByTestId('clickhouse-details-columns')).toBeNull();
    const definition = screen.getByTestId('clickhouse-details-definition');
    expect(definition.textContent).toContain('CREATE TABLE events.hits');
    expect(definition.textContent).toContain('the first 1 MiB shows');
  });

  it("a materialized view's data flow: its source and target; a table with none has no section", () => {
    fakeApi({
      kindLabel: 'Materialized view',
      description: signal({
        ...DESCRIBED,
        kind: 'materialized-view',
        engine: 'MaterializedView',
        flow: { readsFrom: ['events.hits'], writesTo: 'events.hits_daily', readBy: [] }
      })
    });
    renderModal();
    const flow = screen.getByTestId('clickhouse-details-flow');
    expect(flow.textContent).toContain('Reads from');
    expect(flow.textContent).toContain('events.hits');
    expect(flow.textContent).toContain('Writes to');
    expect(flow.textContent).toContain('events.hits_daily');
  });

  it('a cut list says so; an inner table is named; a target the text did not give is left out', () => {
    fakeApi({
      kindLabel: 'Materialized view',
      description: signal({
        ...DESCRIBED,
        kind: 'materialized-view',
        engine: 'MaterializedView',
        flow: {
          readsFrom: ['events.hits'],
          readsFromCut: true,
          writesTo: null,
          ownInnerTable: true,
          readBy: []
        }
      })
    });
    renderModal();
    const flow = screen.getByTestId('clickhouse-details-flow');
    expect(flow.textContent).toContain('events.hits, and more (the first 100 are shown)');
    expect(flow.textContent).toContain('Its own inner table');
  });

  it('a view whose CREATE text did not read claims no target', () => {
    fakeApi({
      kindLabel: 'Materialized view',
      description: signal({
        ...DESCRIBED,
        kind: 'materialized-view',
        engine: 'MaterializedView',
        flow: { readsFrom: ['events.hits'], writesTo: null, readBy: [] }
      })
    });
    renderModal();
    const flow = screen.getByTestId('clickhouse-details-flow');
    expect(flow.textContent).not.toContain('Writes to');
  });

  it('a table with no materialized view reading it shows no data flow', () => {
    fakeApi();
    renderModal();
    expect(screen.queryByTestId('clickhouse-details-flow')).toBeNull();
  });

  it('a dictionary shows its state, and no skip index or projection section with no rows', () => {
    fakeApi({
      kindLabel: 'Dictionary',
      description: signal({
        ...DESCRIBED,
        kind: 'dictionary',
        engine: 'Dictionary',
        skipIndexes: { state: 'available', rows: [] },
        projections: { state: 'available', rows: [] },
        dictionary: {
          state: 'available',
          rows: [
            {
              status: 'LOADED',
              layout: 'HASHED',
              source: 'ClickHouse: events.users',
              elementCount: '1000',
              bytesAllocated: '2048',
              lastException: ''
            }
          ]
        }
      })
    });
    renderModal();
    const dictionary = screen.getByTestId('clickhouse-details-dictionary');
    expect(dictionary.textContent).toContain('LOADED');
    expect(dictionary.textContent).toContain('HASHED');
    expect(screen.queryByTestId('clickhouse-details-skip-indexes')).toBeNull();
    expect(screen.queryByTestId('clickhouse-details-projections')).toBeNull();
  });

  it('Browse, Refresh and Copy reach the controller', () => {
    const api = fakeApi();
    renderModal();
    fireEvent.click(screen.getByTestId('clickhouse-details-browse'));
    fireEvent.click(screen.getByTestId('clickhouse-details-refresh'));
    fireEvent.click(screen.getByTestId('clickhouse-details-copy'));
    expect(api.openBrowse).toHaveBeenCalled();
    expect(api.refresh).toHaveBeenCalled();
    expect(api.copyName).toHaveBeenCalled();
  });
});

describe('the details window tabs and column search', () => {
  it('searches the columns by name or type from eight columns, with N of M', () => {
    const many = Array.from({ length: 9 }, (_, i) => ({
      name: i === 0 ? 'user_id' : `col_${i}`,
      type: i === 1 ? 'UUID' : 'String',
      defaultKind: '',
      defaultExpression: '',
      codec: '',
      comment: '',
      keys: []
    }));
    fakeApi({ description: signal({ ...DESCRIBED, columns: many }) });
    renderModal();
    // The search sits in the Columns section's head, and its count says how many match.
    const columns = screen.getByTestId('clickhouse-details-columns');
    const search = within(columns).getByRole('textbox', { name: 'Find a column' });
    fireEvent.change(search, { target: { value: 'uuid' } });
    expect(columns).toHaveTextContent('Columns1 of 9');
    expect(columns).toHaveTextContent('col_1');
    expect(columns).not.toHaveTextContent('user_id');
    fireEvent.change(search, { target: { value: 'nothing-here' } });
    expect(columns).toHaveTextContent('No column matches the search.');
    // Escape clears a filled search before it would close the window.
    fireEvent.keyDown(search, { key: 'Escape' });
    expect(search).toHaveValue('');
    expect(columns).toHaveTextContent('user_id');
  });

  it('shows no search for a short table', () => {
    fakeApi();
    renderModal();
    expect(screen.queryByRole('textbox', { name: 'Find a column' })).toBeNull();
  });
});
