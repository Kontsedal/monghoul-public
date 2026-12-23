import type { DatabaseMapBridge } from '@renderer/features/databaseMap/databaseMap.bridge';
import { ScanInspector } from '@renderer/features/databaseMap/inspector/inspectorScan';
import type { DatabaseMapScan, ScanGap } from '@shared/databaseMap/databaseMap';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The map's inspector when nothing is selected: the scan's detail while it runs, what it found
 * and could not learn after it ends, and a SQL map's read of its catalog. A gap is said as a
 * gap, and a collection that timed out can be scanned again with fewer documents.
 */

const scanOf = (patch: Partial<DatabaseMapScan> = {}): DatabaseMapScan => ({
  id: 's1',
  status: 'running',
  options: { sampleSize: 100, deadlineSeconds: 120, verify: true },
  startedAt: '2026-12-01T10:00:00.000Z',
  elapsedMs: 20_000,
  progress: { collectionsDone: 4, collectionsTotal: 10 },
  budget: { valuesChecked: 1234, valuesBudget: 2000, commands: 56 },
  found: { verified: 0, likely: 0 },
  gaps: [],
  remaining: 0,
  ...patch
});

function show(scan: DatabaseMapScan | null, patch: Partial<DatabaseMapBridge> = {}) {
  const scanCollection = vi.fn();
  const openDeleteMap = vi.fn();
  const c = {
    scan,
    map: { providerId: 'mongodb', relationships: [] },
    scanning: scan?.status === 'running',
    scanCollection,
    openDeleteMap,
    ...patch
  } as unknown as DatabaseMapBridge;
  render(<ScanInspector c={c} />);
  const text = () => screen.getByTestId('map-inspector-scan').textContent ?? '';
  return { scanCollection, openDeleteMap, text };
}

const GAPS: ScanGap[] = [
  { kind: 'deadline', message: 'The time limit was 120 s.' },
  { collection: 'orders', kind: 'unauthorized', command: 'listIndexes', message: 'not allowed' },
  { collection: 'events', kind: 'fields', message: '300 fields, 256 checked' },
  { collection: 'logs', kind: 'timeout', message: 'timed out after 3 s' },
  { kind: 'error', message: 'the server closed the connection' }
];

describe('a running scan', () => {
  it('says how far it is, what it does now, what it found and its budget', () => {
    const { text } = show(
      scanOf({
        progress: {
          collectionsDone: 4,
          collectionsTotal: 10,
          current: {
            collection: 'orders',
            step: 'checking',
            path: 'userId',
            target: 'users',
            total: 32
          }
        },
        found: { verified: 1, likely: 2 },
        budget: {
          valuesChecked: 1234,
          valuesBudget: 2000,
          commands: 56,
          slowest: { ms: 2500, collection: 'events' }
        }
      })
    );
    expect(text()).toContain('4 of 10 collections');
    // 20 s for 4 collections: about 30 s for the other 6.
    expect(text()).toContain('20 s · about 30 s left');
    expect(text()).toContain('Checking orders.userId against users · 32 values');
    expect(text()).toContain('3 references: 1 verified, 2 likely.');
    expect(text()).toContain('Slowest command2.5 s · events');
    expect(text()).toContain('Stop keeps everything already found');
  });

  it('with nothing found and nothing done yet, says so and gives no time left', () => {
    const { text } = show(
      scanOf({
        progress: {
          collectionsDone: 0,
          collectionsTotal: 3,
          current: { collection: 'a', step: 'reading' }
        },
        elapsedMs: 0
      })
    );
    expect(text()).toContain('No references yet.');
    expect(text()).toContain('0 s');
    expect(text()).not.toContain('left');
    expect(text()).toContain('Reading the size and indexes of a');
  });

  it("names each gap's kind, and a collection that timed out offers no retry while scanning", () => {
    const { text } = show(scanOf({ gaps: GAPS }));
    expect(text()).toContain('The scan stopped at its time limit');
    expect(text()).toContain('orders: its indexes were not read');
    expect(text()).toContain('events: not every field was checked');
    expect(text()).toContain('logs is unknown');
    expect(text()).toContain('A collection is unknown');
    expect(screen.queryByRole('button', { name: 'Retry with 20 documents' })).toBeNull();
  });

  it('a SQL map counts lines, and its Stop starts again from the first', () => {
    const { text } = show(scanOf(), {
      map: { providerId: 'postgresql', relationships: [] } as never
    });
    expect(text()).toContain('4 of 10 lines');
    expect(text()).toContain('Stop keeps every line already checked.');
  });
});

describe('an ended scan', () => {
  it('a stopped scan says how many collections are left; a timed-out one retries with 20 documents', () => {
    const { text, scanCollection, openDeleteMap } = show(
      scanOf({ status: 'stopped', remaining: 3, gaps: [GAPS[3]!] })
    );
    expect(text()).toContain('Stopped, 3 collections to go');
    fireEvent.click(screen.getByRole('button', { name: 'Retry with 20 documents' }));
    expect(scanCollection).toHaveBeenCalledWith('logs', 20);
    fireEvent.click(screen.getByTestId('map-delete'));
    expect(openDeleteMap).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'a stopped scan with one to go',
      { status: 'stopped', remaining: 1 },
      'Stopped, 1 collection to go'
    ],
    ['a stopped scan with none to go', { status: 'stopped', remaining: 0 }, 'Stopped'],
    [
      'a finished scan with a gap',
      { status: 'finished', gaps: [GAPS[0]!] },
      'Finished, with 1 gap'
    ],
    ['a finished scan with gaps', { status: 'finished', gaps: GAPS }, 'Finished, with 5 gaps'],
    ['a finished scan', { status: 'finished' }, 'Finished']
  ] as const)('%s says so', (_name, patch, status) => {
    const { text } = show(
      scanOf({ ...(patch as Partial<DatabaseMapScan>), finishedAt: '2026-12-01T10:01:00.000Z' })
    );
    expect(text()).toContain(`Last scan${status}`);
    expect(text()).toContain('10 collections · 20 s');
  });

  it('with no scan, says what to select', () => {
    show(null);
    expect(screen.getByText(/Select a collection, or a field on the map/)).toBeInTheDocument();
  });
});

describe("a SQL map's catalog", () => {
  it('PostgreSQL counts its relations, its foreign keys and the lines a scan verified', () => {
    const { text } = show(scanOf({ status: 'finished', found: { verified: 5, likely: 2 } }), {
      map: {
        providerId: 'postgresql',
        relationships: [{ origin: 'catalog' }, { origin: 'catalog' }, { origin: 'scan' }]
      } as never
    });
    expect(text()).toContain('Read');
    expect(text()).toContain('10 relations');
    expect(text()).toContain('Foreign keys2');
    expect(text()).toContain('Verified by a scan3');
    expect(text()).toContain('Likely2');
  });

  it('ClickHouse counts tables and has no foreign keys; a failed scan says why', () => {
    const { text } = show(
      scanOf({
        status: 'failed',
        error: { message: 'timeout' },
        gaps: [GAPS[4]!],
        progress: { collectionsDone: 1, collectionsTotal: 1 }
      }),
      { map: { providerId: 'clickhouse', relationships: [] } as never }
    );
    expect(text()).toContain('Read, with 1 gap');
    expect(text()).toContain('1 table');
    expect(text()).not.toContain('Foreign keys');
    expect(screen.getByTestId('map-scan-ended')).toHaveTextContent('The last Scan failed: timeout');
  });

  it('a stopped SQLite scan says it did not check every line', () => {
    show(scanOf({ status: 'stopped' }), {
      map: { providerId: 'sqlite', relationships: [] } as never
    });
    expect(screen.getByTestId('map-scan-ended')).toHaveTextContent(
      'The last Scan stopped before it checked every line.'
    );
  });
});
