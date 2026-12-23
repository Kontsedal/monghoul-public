import { SCAN_NOT_READY_REASON } from '@renderer/features/databaseMap/databaseMap.actions';
import type { DatabaseMapBridge } from '@renderer/features/databaseMap/databaseMap.bridge';
import { DatabaseMapView, Toolbar } from '@renderer/features/databaseMap/databaseMap.view';
import { Inspector } from '@renderer/features/databaseMap/inspector/inspector';
import { FirstRun } from '@renderer/features/databaseMap/scan/firstRun';
import { EmptyDatabase, ScanFailed } from '@renderer/features/databaseMap/states';
import {
  type DatabaseMap,
  type DatabaseMapRelationship,
  DEFAULT_SCAN_OPTIONS
} from '@shared/databaseMap/databaseMap';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  POSTGRESQL_MAP,
  POSTGRESQL_MAP_SCANNING
} from '../../../../../.storybook/fixtures/databaseMapPostgresql';

/**
 * The map's inspector on a PostgreSQL map: a declared line has no verdict and shows its join; a
 * table has no Schema or Scan; the catalog read replaces the scan's summary.
 */

function bridge(
  over: Partial<DatabaseMapBridge>,
  map: DatabaseMap = POSTGRESQL_MAP
): DatabaseMapBridge {
  const fixed: Partial<DatabaseMapBridge> = {
    map,
    scan: map.scan,
    shown: map.relationships,
    selection: null,
    selectedRelationship: undefined,
    selectedCollection: undefined,
    undo: null,
    focus: null,
    scanning: false,
    scanOptions: map.scan?.options ?? DEFAULT_SCAN_OPTIONS,
    scanReady: true,
    ...over
  };
  return new Proxy(fixed, {
    get: (target, key: string) => (key in target ? target[key as keyof DatabaseMapBridge] : vi.fn())
  }) as DatabaseMapBridge;
}

const LINE = POSTGRESQL_MAP.relationships[0] as DatabaseMapRelationship;

describe('a Scan the tab cannot send yet', () => {
  it('says why on the toolbar, the first-run screen and both states', () => {
    const waiting = {
      scanReady: false,
      phase: 'failed' as const,
      toolbarFit: { showLabels: true, showStatus: false, showSettingsText: true }
    };
    const { unmount } = render(<Toolbar c={bridge(waiting)} />);
    const scan = screen.getByRole('button', { name: 'Scan' });
    expect(scan).toBeDisabled();
    expect(scan).toHaveAttribute('title', SCAN_NOT_READY_REASON);
    expect(screen.getByTestId('map-scan-settings')).toHaveAttribute('title', SCAN_NOT_READY_REASON);
    unmount();
    for (const view of [
      <FirstRun key="first" c={bridge(waiting)} />,
      <ScanFailed key="failed" c={bridge(waiting)} />,
      <EmptyDatabase key="empty" c={bridge(waiting)} />
    ]) {
      const shown = render(view);
      const button = screen.getByRole('button', { name: /Start scan|Try again|Scan again/ });
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute('title', SCAN_NOT_READY_REASON);
      shown.unmount();
    }
  });

  it("says during a scan that the settings are the next scan's, and drops the words first", () => {
    const fitOf = (showSettingsText: boolean) => ({
      showLabels: true,
      showStatus: true,
      showSettingsText
    });
    const running = { scanning: true, scanReady: true, phase: 'failed' as const };
    const first = render(<Toolbar c={bridge({ ...running, toolbarFit: fitOf(true) })} />);
    expect(screen.getByTestId('map-scan-settings')).toHaveTextContent('Next: 2 min, 100 values');
    first.unmount();
    render(<Toolbar c={bridge({ ...running, toolbarFit: fitOf(false) })} />);
    const button = screen.getByTestId('map-scan-settings');
    expect(button).not.toHaveTextContent('100 values');
    expect(button).toHaveAccessibleName('Scan settings: 2 min, 100 values');
  });

  it('the error box offers Retry, and Scan stays on', () => {
    const retryMap = vi.fn();
    render(
      <DatabaseMapView
        controller={bridge({
          phase: 'error',
          errorMessage: 'connect ECONNREFUSED',
          scanReady: true,
          retryMap,
          containerRef: () => {},
          toolbarFit: { showLabels: true, showStatus: false, showSettingsText: true }
        })}
      />
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retryMap).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Scan' })).toBeEnabled();
  });
});

describe('the inspector of a PostgreSQL map', () => {
  it('a declared line: its columns, the declaration, the join, and no verdict', () => {
    render(<Inspector c={bridge({ selectedRelationship: LINE })} />);
    expect(screen.getByText('sales.orders (customer_id, region)')).toBeInTheDocument();
    expect(screen.getByText(/The database declares this foreign key/)).toBeInTheDocument();
    expect(screen.getByText('As a join')).toBeInTheDocument();
    expect(screen.getByText(/JOIN "sales"\."customers" AS t/)).toBeInTheDocument();
    expect(screen.queryByTestId('map-confirm')).toBeNull();
    expect(screen.queryByText('Not a reference?')).toBeNull();
    expect(screen.queryByText(/\$lookup/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Open in a SQL query' })).toBeInTheDocument();
  });

  it('a table: Open in a SQL query, and no Schema, no Scan, no MongoDB sizes', () => {
    const orders = POSTGRESQL_MAP.collections.find((c) => c.name === 'sales.orders')!;
    render(
      <Inspector
        c={bridge({
          selection: { kind: 'collection', name: 'sales.orders' },
          selectedCollection: orders
        })}
      />
    );
    expect(screen.getByText('Table')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open in a SQL query' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Schema/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Scan this/ })).toBeNull();
    expect(screen.getByText('Documents').closest('[hidden]')).not.toBeNull();
  });

  it('nothing selected: the catalog read, not a scan', () => {
    render(<Inspector c={bridge({})} />);
    expect(screen.getByText('Catalog')).toBeInTheDocument();
    expect(screen.getByText('Foreign keys')).toBeInTheDocument();
  });

  it('counts the declared keys apart from the lines a Scan verified', () => {
    const keys = POSTGRESQL_MAP.relationships.filter((r) => r.origin === 'catalog').length;
    const scan = { ...POSTGRESQL_MAP.scan!, found: { verified: keys + 1, likely: 1 } };
    render(<Inspector c={bridge({ scan }, { ...POSTGRESQL_MAP, scan })} />);
    expect(screen.getByText('Foreign keys').nextElementSibling).toHaveTextContent(String(keys));
    expect(screen.getByText('Verified by a scan').nextElementSibling).toHaveTextContent('1');
    expect(screen.queryByText('Values checked')).toBeNull();
  });

  it('says how the last Scan ended when it stopped or failed, with no Resume', () => {
    const stopped = { ...POSTGRESQL_MAP.scan!, status: 'stopped' as const, remaining: 0 };
    const { unmount } = render(
      <Inspector c={bridge({ scan: stopped }, { ...POSTGRESQL_MAP, scan: stopped })} />
    );
    expect(screen.getByTestId('map-scan-ended')).toHaveTextContent(
      'The last Scan stopped before it checked every line.'
    );
    expect(screen.queryByText(/Resume/)).toBeNull();
    unmount();
    const failed = {
      ...POSTGRESQL_MAP.scan!,
      status: 'failed' as const,
      error: { message: 'connection lost' }
    };
    render(<Inspector c={bridge({ scan: failed }, { ...POSTGRESQL_MAP, scan: failed })} />);
    expect(screen.getByTestId('map-scan-ended')).toHaveTextContent(
      'The last Scan failed: connection lost'
    );
  });
});

describe('a Likely line and a Scan on a PostgreSQL map', () => {
  const LIKELY = POSTGRESQL_MAP.relationships.find(
    (r) => r.origin === 'scan'
  ) as DatabaseMapRelationship;

  it("a Likely line: MongoDB's evidence with no saved-query line, its join, Confirm", () => {
    render(<Inspector c={bridge({ selectedRelationship: LIKELY })} />);
    expect(screen.getByText(/Values not checked/)).toBeInTheDocument();
    expect(screen.getByText('product_id names sales.products')).toBeInTheDocument();
    expect(screen.queryByText('No saved query uses it')).toBeNull();
    expect(screen.getByText('As a join')).toBeInTheDocument();
    expect(screen.getByText(/JOIN "sales"\."products" AS t/)).toBeInTheDocument();
    expect(screen.queryByText(/\$lookup/)).toBeNull();
    expect(screen.getByTestId('map-confirm')).toBeInTheDocument();
  });

  it('a running Scan counts lines and offers no Resume', () => {
    const scan = { ...POSTGRESQL_MAP_SCANNING.scan! };
    render(<Inspector c={bridge({ scan, scanning: true }, POSTGRESQL_MAP_SCANNING)} />);
    expect(screen.getByText('0 of 1 lines')).toBeInTheDocument();
    expect(screen.getByText(/Stop keeps every line already checked/)).toBeInTheDocument();
    expect(screen.queryByText(/Resume scan/)).toBeNull();
  });
});

describe("a line's decision on a PostgreSQL map (MongoDB's Decision)", () => {
  const LIKELY = POSTGRESQL_MAP.relationships.find(
    (r) => r.origin === 'scan'
  ) as DatabaseMapRelationship;

  it('each verdict state offers its one action, and the join copies and opens', () => {
    const cases: [Partial<DatabaseMapRelationship>, string, keyof DatabaseMapBridge][] = [
      [{}, 'Dismiss', 'dismiss'],
      [{ verdict: 'dismissed', verdictOrigin: 'user' }, 'Restore', 'clearVerdict'],
      [{ verdict: 'confirmed', verdictOrigin: 'user' }, 'Undo', 'clearVerdict'],
      [{ origin: 'user' }, 'Remove', 'removeRelationship'],
      [{ origin: 'mcp', mcpClient: 'Claude Code' }, 'Open AI activity', 'openAiActivity'],
      [{ tier: 'verified' }, 'Dismiss', 'dismiss']
    ];
    const actions = () => ({
      dismiss: vi.fn(),
      clearVerdict: vi.fn(),
      removeRelationship: vi.fn(),
      openAiActivity: vi.fn(),
      openLookupInQueryTab: vi.fn(),
      copyLookup: vi.fn()
    });
    for (const [patch, label, action] of cases) {
      const c = bridge({ ...actions(), selectedRelationship: { ...LIKELY, ...patch } });
      const { unmount } = render(<Inspector c={c} />);
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(c[action], label).toHaveBeenCalled();
      unmount();
    }
    const c = bridge({ ...actions(), selectedRelationship: LIKELY });
    render(<Inspector c={c} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open in a SQL query' }));
    fireEvent.click(screen.getByRole('button', { name: /Copy/ }));
    expect(c.openLookupInQueryTab).toHaveBeenCalledWith(LIKELY.id);
    expect(c.copyLookup).toHaveBeenCalledWith(LIKELY.id);
  });
});

describe('the toolbar of a PostgreSQL map', () => {
  it('has Scan and Add relationship, and counts relations and foreign keys', () => {
    render(
      <Toolbar
        c={bridge({
          phase: 'ready',
          view: 'map',
          show: 'default',
          findingCount: 3,
          toolbarFit: { showStatus: true, showLabels: true, showSettingsText: true },
          exportMenu: []
        })}
      />
    );
    expect(screen.getByRole('button', { name: 'Scan' })).toHaveAttribute(
      'title',
      'Check the likely lines against their values'
    );
    expect(screen.getByRole('button', { name: 'Add relationship' })).toBeInTheDocument();
    expect(screen.getByText(/6 relations · 4 foreign keys/)).toBeInTheDocument();
  });
});

describe("the first-run screen's line", () => {
  it('says what a scan gives on a MongoDB map, and not on a PostgreSQL one', () => {
    const mongo = { ...POSTGRESQL_MAP, providerId: undefined, dbName: 'shop' } as DatabaseMap;
    const first = render(<FirstRun c={bridge({ dbName: 'shop', phase: 'first-run' }, mongo)} />);
    expect(screen.getByTestId('map-first-run-why')).toHaveTextContent(
      'A scan lets query results link to the documents they reference.'
    );
    first.unmount();
    render(<FirstRun c={bridge({ phase: 'first-run' })} />);
    expect(screen.queryByTestId('map-first-run-why')).toBeNull();
  });
});
