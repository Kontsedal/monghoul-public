import { describe, expect, it } from 'bun:test';
import { decodeTabData } from '@sidecar/workspace/tabs/tabRowDecoder';

/**
 * `tabs.data` is a JSON column, so SQLite hands back whatever was written. Asserting the shape
 * (`data['viewType'] as QueryTab['viewType']`) is a promise to the compiler rather than a check:
 * a row holding `viewType: 'tabel'` would reach the renderer typed as valid and fail somewhere
 * with no idea where the value came from.
 *
 * The rule these pin is **degrade the field, never the tab**. A bad value is dropped and its
 * setting opens at the default; the tab still opens. Rejecting the row would turn one bad
 * persisted column width into a workspace that will not load, and a workspace is the one thing
 * a user cannot rebuild by retrying.
 */

describe('decodeTabData — a healthy row', () => {
  it('keeps every field of a fully populated query tab', () => {
    const data = decodeTabData(
      'query',
      {
        connectionId: 'conn-1',
        dbName: 'shop',
        code: 'db.orders.find()',
        readPreference: 'secondaryPreferred',
        viewType: 'table',
        pinnedColumns: ['_id'],
        tableConfig: { columnWidths: { _id: 120 }, sortColumn: 'total', sortDirection: 'desc' },
        treeConfig: { keyColWidth: 240 },
        previewDrawer: { open: true, width: 320 },
        editorSplitSize: 40,
        resultFullscreen: 'window',
        editorMode: 'builder',
        builderStages: [
          { id: 's1', operator: '$match', body: '{}', enabled: true, collapsed: false }
        ],
        builderCollectionName: 'orders',
        pageSize: 100
      },
      'tab-1'
    );

    expect(data.viewType).toBe('table');
    expect(data.readPreference).toBe('secondaryPreferred');
    expect(data.tableConfig).toEqual({
      columnWidths: { _id: 120 },
      sortColumn: 'total',
      sortDirection: 'desc'
    });
    expect(data.builderStages).toHaveLength(1);
    expect(data.pageSize).toBe(100);
    expect(data.editorSplitSize).toBe(40);
  });

  it('gives a null data column the defaults for its type rather than throwing', () => {
    expect(decodeTabData('query', null, 'tab-1')).toEqual({
      connectionId: '',
      dbName: '',
      code: '',
      // A row written before the code's revision reads 0.
      codeRevision: 0
    });
    expect(decodeTabData('cluster-monitor', null, 'tab-2')).toEqual({
      connectionId: '',
      pollIntervalMs: 5000
    });
  });

  it('treats a data column that is not an object as empty', () => {
    // Not reachable through the app, but the column will hold whatever was written to it.
    expect(decodeTabData('markdown', '[]', 'tab-1')).toEqual({ content: '' });
    expect(decodeTabData('markdown', [1, 2], 'tab-1')).toEqual({ content: '' });
  });
});

describe('decodeTabData — a row that does not match its type', () => {
  it('drops an unrecognised viewType and keeps everything around it', () => {
    const data = decodeTabData(
      'query',
      { connectionId: 'c', dbName: 'd', code: 'x', viewType: 'tabel', pageSize: 50 },
      'tab-1'
    );

    expect(data.viewType).toBeUndefined();
    expect(data.code).toBe('x');
    expect(data.pageSize).toBe(50);
  });

  it('drops a readPreference and a fullscreen mode that are not in their enums', () => {
    const data = decodeTabData(
      'query',
      { connectionId: 'c', dbName: 'd', readPreference: 'closest', resultFullscreen: 'fullscreen' },
      'tab-1'
    );

    expect(data.readPreference).toBeUndefined();
    expect(data.resultFullscreen).toBeUndefined();
  });

  it('drops a config object whose members are the wrong type', () => {
    const data = decodeTabData(
      'query',
      { connectionId: 'c', dbName: 'd', previewDrawer: { open: 'yes', width: '320' } },
      'tab-1'
    );

    expect(data.previewDrawer).toBeUndefined();
  });

  it('falls a non-string code back to empty rather than shipping a number to the editor', () => {
    const data = decodeTabData('query', { connectionId: 'c', dbName: 'd', code: 42 }, 'tab-1');
    expect(data.code).toBe('');
  });

  it('falls a non-numeric poll interval back to the 5s default', () => {
    const data = decodeTabData(
      'cluster-monitor',
      { connectionId: 'c', pollIntervalMs: 'fast' },
      'tab-1'
    );
    expect(data.pollIntervalMs).toBe(5000);
  });

  it('replaces a missing required id with an empty string, not undefined', () => {
    // `Tab` types `connectionId` as `string`; an unconfigured tab is a real state.
    const data = decodeTabData('user-management', {}, 'tab-1');
    expect(data.connectionId).toBe('');
  });
});

describe('decodeTabData — the stripping the parity guard exists for', () => {
  it('drops a key no schema declares', () => {
    // This is z.object's behaviour, and it is why `TabDataParity` in the decoder is a
    // compile-time check: a `Tab` field added to `@shared/types` and forgotten here would be
    // deleted from every user's workspace on the next read, silently.
    const data = decodeTabData(
      'query',
      { connectionId: 'c', dbName: 'd', somethingNewNobodyDeclared: 'kept?' },
      'tab-1'
    ) as Record<string, unknown>;

    expect(data['somethingNewNobodyDeclared']).toBeUndefined();
  });
});
