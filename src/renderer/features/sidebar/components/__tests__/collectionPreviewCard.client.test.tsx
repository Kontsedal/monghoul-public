import {
  CollectionPreviewCard,
  ConnectionPreviewCard,
  DatabasePreviewCard,
  IndexesPreviewCard,
  IndexPreviewCard,
  SchemaPreviewCard
} from '@renderer/features/sidebar/components/collectionPreviewCard';
import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/utils/formatters', () => ({
  formatBytes: (value: number) => `${value} B`,
  formatCount: (value: number) => `${value} count`,
  formatDuration: (value: number) => `${value} ms`,
  formatRelativeTime: () => 'recently'
}));

const anchor = {
  left: 100,
  right: 140,
  top: 60,
  bottom: 80,
  width: 40,
  height: 20,
  x: 100,
  y: 60,
  toJSON: () => ({})
} as DOMRect;

describe('sidebar preview cards', () => {
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1200 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 800 });
  });

  it('positions cards beside the anchor and flips/clamps near viewport edges', () => {
    const { rerender } = render(
      <CollectionPreviewCard
        anchorRect={anchor}
        data={{ collectionName: 'orders', connectionName: 'Local', dbName: 'shop' }}
      />
    );
    expect(screen.getByText('orders').closest('.fixed')).toHaveStyle({ left: '148px', top: '8px' });

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 180 });
    rerender(
      <CollectionPreviewCard
        anchorRect={{ ...anchor, left: 250, right: 290, top: 170 } as DOMRect}
        sidebarRight={290}
        data={{ collectionName: 'orders', connectionName: 'Local', dbName: 'shop' }}
      />
    );
    expect(screen.getByText('orders').closest('.fixed')).toHaveStyle({ left: '22px', top: '12px' });
  });

  it('shows collection suggestions when statistics and schema are absent', () => {
    render(
      <CollectionPreviewCard
        anchorRect={anchor}
        data={{ collectionName: 'orders', connectionName: 'Local', dbName: 'shop' }}
      />
    );
    expect(screen.getByText('Right-click to calculate size stats')).toBeInTheDocument();
    expect(screen.getByText('Right-click to analyze schema')).toBeInTheDocument();
  });

  it('summarizes all collection metadata and pluralizes index counts', () => {
    const data = {
      collectionName: 'orders',
      connectionName: 'Local',
      dbName: 'shop',
      documentCount: 1200,
      dataSize: 4000,
      storageSize: 2048,
      avgDocumentSize: 128,
      totalIndexSize: 512,
      schema: { sampleSize: 100, analyzedAt: '2026-08-01T00:00:00Z' },
      indexCount: 2,
      validation: { level: 'strict', action: 'error' },
      writeProtected: true
    };
    const { rerender } = render(<CollectionPreviewCard anchorRect={anchor} data={data} />);
    expect(screen.getByText('1200 count documents')).toBeInTheDocument();
    expect(screen.getByText('2048 B (~128 B/doc)')).toBeInTheDocument();
    expect(screen.getByText('Schema (100 docs, recently)')).toBeInTheDocument();
    expect(screen.getByText('2 indexes (512 B)')).toBeInTheDocument();
    expect(screen.getByText('Validator (strict, error)')).toBeInTheDocument();
    expect(screen.getByText('Write-protected')).toBeInTheDocument();
    expect(screen.queryByText(/Right-click/)).toBeNull();

    rerender(
      <CollectionPreviewCard
        anchorRect={anchor}
        data={{ ...data, indexCount: 1, totalIndexSize: 0, avgDocumentSize: 0 }}
      />
    );
    expect(screen.getByText('1 index')).toBeInTheDocument();
  });

  it("draws an engine's columns and triggers, with no stats block and no MongoDB hint", () => {
    const { rerender } = render(
      <CollectionPreviewCard
        anchorRect={anchor}
        data={{
          collectionName: 'orders',
          connectionName: 'Inventory',
          dbName: 'main',
          kindLabel: 'table · STRICT',
          columnCount: 4,
          indexCount: 2,
          triggerCount: 1,
          suggestions: []
        }}
      />
    );
    expect(screen.getByText('4 columns')).toBeInTheDocument();
    expect(screen.getByText('2 indexes')).toBeInTheDocument();
    expect(screen.getByText('1 trigger')).toBeInTheDocument();
    expect(screen.getByText(/main · table · STRICT/)).toBeInTheDocument();
    expect(screen.queryByText(/documents/)).toBeNull();
    expect(screen.queryByText(/Right-click/)).toBeNull();
    // One column, and no trigger row for none.
    rerender(
      <CollectionPreviewCard
        anchorRect={anchor}
        data={{
          collectionName: 'recent',
          connectionName: 'Inventory',
          dbName: 'main',
          columnCount: 1,
          triggerCount: 0,
          suggestions: []
        }}
      />
    );
    expect(screen.getByText('1 column')).toBeInTheDocument();
    expect(screen.queryByText(/trigger/)).toBeNull();
  });

  it('renders database counts, sizes, protection, and the missing-stats suggestion', () => {
    const { rerender } = render(
      <DatabasePreviewCard
        anchorRect={anchor}
        data={{ dbName: 'shop', connectionName: 'Local', collectionCount: 1 }}
      />
    );
    // The count is the full number, not the short form.
    expect(screen.getByText('1 collection')).toBeInTheDocument();
    expect(screen.getByText('Right-click to calculate size stats')).toBeInTheDocument();

    rerender(
      <DatabasePreviewCard
        anchorRect={anchor}
        data={{
          dbName: 'shop',
          connectionName: 'Local',
          collectionCount: 1234,
          dataSize: 3000,
          storageSize: 2000,
          indexSize: 500,
          writeProtected: true
        }}
      />
    );
    expect(screen.getByText('1,234 collections')).toBeInTheDocument();
    expect(screen.getByText('3000 B uncompressed')).toBeInTheDocument();
    expect(screen.getByText('2000 B on disk')).toBeInTheDocument();
    expect(screen.getByText('500 B in indexes')).toBeInTheDocument();
    expect(screen.getByText('Write-protected')).toBeInTheDocument();
  });

  it('renders index keys, flags, access statistics, and every TTL unit', () => {
    const base = {
      indexName: 'customer_idx',
      collectionName: 'orders',
      dbName: 'shop',
      connectionName: 'Local',
      key: { customerId: 1 as const, createdAt: -1 as const },
      unique: true,
      sparse: true,
      partialFilterExpression: { active: true },
      expireAfterSeconds: 30,
      size: 1024,
      accessOps: 20,
      accessSince: '2026-08-01T00:00:00Z'
    };
    const { rerender } = render(<IndexPreviewCard anchorRect={anchor} data={base} />);
    expect(screen.getByText('customerId: asc')).toBeInTheDocument();
    expect(screen.getByText('createdAt: desc')).toBeInTheDocument();
    expect(screen.getByText('Unique')).toBeInTheDocument();
    expect(screen.getByText('Sparse')).toBeInTheDocument();
    expect(screen.getByText('Partial')).toBeInTheDocument();
    expect(screen.getByText('TTL (30s)')).toBeInTheDocument();
    expect(screen.getByText('20 count ops since recently')).toBeInTheDocument();

    rerender(<IndexPreviewCard anchorRect={anchor} data={{ ...base, expireAfterSeconds: 120 }} />);
    expect(screen.getByText('TTL (2m)')).toBeInTheDocument();
    rerender(<IndexPreviewCard anchorRect={anchor} data={{ ...base, expireAfterSeconds: 7200 }} />);
    expect(screen.getByText('TTL (2h)')).toBeInTheDocument();
    rerender(
      <IndexPreviewCard
        anchorRect={anchor}
        data={{ ...base, expireAfterSeconds: 172800, accessOps: 0, accessSince: undefined }}
      />
    );
    expect(screen.getByText('TTL (2d)')).toBeInTheDocument();
    expect(screen.getByText('0 count ops')).toBeInTheDocument();
  });

  it('summarizes an indexes folder and limits its item preview', () => {
    const indexes = Array.from({ length: 8 }, (_, index) => ({
      name: `index_${index}`,
      key: { _id: 1 as const },
      unique: index === 0,
      sparse: index < 2,
      size: index === 0 ? 128 : undefined,
      accessOps: index + 1
    }));
    render(
      <IndexesPreviewCard
        anchorRect={anchor}
        data={{
          collectionName: 'orders',
          dbName: 'shop',
          connectionName: 'Local',
          indexes,
          totalIndexSize: 4096
        }}
      />
    );
    expect(screen.getByText('(8)')).toBeInTheDocument();
    expect(screen.getByText('4096 B total')).toBeInTheDocument();
    expect(screen.getByText('36 count total ops')).toBeInTheDocument();
    expect(screen.getByText('1 unique, 2 sparse')).toBeInTheDocument();
    expect(screen.getByText('128 B')).toBeInTheDocument();
    expect(screen.getByText('+2 more')).toBeInTheDocument();
    expect(screen.queryByText('index_7')).toBeNull();
  });

  it('walks nested schema fields and reports the counts the Schema modal shows', () => {
    render(
      <SchemaPreviewCard
        anchorRect={anchor}
        data={{
          collectionName: 'orders',
          dbName: 'shop',
          connectionName: 'Local',
          sampleSize: 100,
          analyzedAt: '2026-08-01T00:00:00Z',
          fields: [
            { name: '_id', types: ['objectId'], count: 100 },
            {
              name: 'customer',
              types: ['object'],
              count: 80,
              nested: [{ name: 'email', types: ['string'], count: 100, enumValues: ['a', 'b'] }]
            }
          ]
        }}
      />
    );
    expect(screen.getByText('100 documents sampled')).toBeInTheDocument();
    expect(screen.getByText('Analyzed recently')).toBeInTheDocument();
    // `email` is counted against `customer`, as the modal counts it, so only `customer` is
    // sparse. Counting it against the whole sample would call it optional too.
    expect(screen.getByText('3 fields · 1 sparse')).toBeInTheDocument();
    expect(screen.getByText('1 with values')).toBeInTheDocument();
    expect(screen.getByText('Click to open the schema')).toBeInTheDocument();
  });

  it('shows the document total, the indexed count and a write since the analysis', () => {
    render(
      <SchemaPreviewCard
        anchorRect={anchor}
        data={{
          collectionName: 'orders',
          dbName: 'shop',
          connectionName: 'Local',
          sampleSize: 500,
          analyzedAt: new Date().toISOString(),
          documentCount: 48210,
          changedAt: new Date().toISOString(),
          indexes: [{ keys: { status: 1 } }],
          fields: [{ name: 'status', types: ['Int32', 'string'], count: 500 }]
        }}
      />
    );
    // Any group separator: the count is locale-formatted, and `uk-UA` puts a no-break space there.
    expect(screen.getByText(/^500 of 48.?210 documents$/u)).toBeInTheDocument();
    expect(screen.getByText('1 with mixed types')).toBeInTheDocument();
    expect(screen.getByText('1 indexed')).toBeInTheDocument();
    expect(screen.getByText('May have changed')).toBeInTheDocument();
  });

  it('the card names the engine before the host', () => {
    render(
      <ConnectionPreviewCard
        anchorRect={anchor}
        data={{
          connectionName: 'Analytics',
          engine: 'PostgreSQL',
          host: 'db:5432/shop',
          databaseCount: 2
        }}
      />
    );
    expect(screen.getByTitle('PostgreSQL · db:5432/shop')).toHaveTextContent(
      'PostgreSQL · db:5432/shop'
    );
  });

  it('renders complete connection topology, security, settings, and scoped protection', () => {
    const data = {
      connectionName: 'Production',
      host: 'db.example.com',
      databaseCount: 3,
      totalCollections: 12,
      totalDataSize: 10_000,
      totalStorageSize: 8_000,
      serverVersion: '8.0',
      authMethod: 'scram-sha-256',
      connectionType: 'replica-set',
      replicaSetName: 'rs0',
      readPreference: 'secondaryPreferred',
      sshEnabled: true,
      sslEnabled: true,
      resultCap: 250,
      timeout: 30_000,
      autoExplain: false,
      writeProtection: {
        enabled: true,
        protectedDatabases: ['admin'],
        protectedCollections: ['users', 'audit']
      },
      isOnline: true
    };
    const { rerender } = render(<ConnectionPreviewCard anchorRect={anchor} data={data} />);
    expect(screen.getByText('v8.0')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('10000 B')).toBeInTheDocument();
    expect(screen.getByText('8000 B')).toBeInTheDocument();
    expect(screen.getByText(/Replica set.*rs0/)).toBeInTheDocument();
    expect(screen.getByText('Secondary preferred')).toBeInTheDocument();
    expect(screen.getByText('SCRAM-SHA-256')).toBeInTheDocument();
    expect(screen.getByText('TLS + SSH tunnel')).toBeInTheDocument();
    expect(screen.getByText('250 count')).toBeInTheDocument();
    expect(screen.getByText('30000 ms')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.getByText('1 db, 2 colls')).toBeInTheDocument();

    rerender(
      <ConnectionPreviewCard
        anchorRect={anchor}
        data={{
          ...data,
          isOnline: false,
          authMethod: 'custom-auth',
          readPreference: 'custom-read',
          sslEnabled: false,
          writeProtection: { enabled: true, protectedDatabases: [], protectedCollections: [] }
        }}
      />
    );
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
    expect(screen.getByText('custom-auth')).toBeInTheDocument();
    expect(screen.getByText('custom-read')).toBeInTheDocument();
    expect(screen.getByText('SSH tunnel')).toBeInTheDocument();
    expect(screen.getByText('All')).toBeInTheDocument();
    // No Listed row unless a cached listing gave its time.
    expect(screen.queryByText('Listed')).toBeNull();
    const listedAt = Date.now() - 3 * 3_600_000;

    rerender(
      <ConnectionPreviewCard anchorRect={anchor} data={{ ...data, isOnline: false, listedAt }} />
    );
    expect(screen.getByText('Listed')).toBeInTheDocument();
    // The formatters are mocked: `formatRelativeTime` answers `recently`.
    expect(screen.getByText('recently')).toBeInTheDocument();
  });
});
