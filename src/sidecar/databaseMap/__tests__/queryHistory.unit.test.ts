import { describe, expect, it } from 'bun:test';
import { DatabaseMapModel } from '@sidecar/databaseMap/databaseMapModel';

/**
 * The `$lookup` miner's inputs: the saved queries of the database, and the stored query texts the
 * activity reads answer for the profile and the database. Only a history text with a `$lookup` goes
 * to the miner.
 */

type QueryCode = { queryCode(connectionId: string, dbName: string): Promise<unknown> };

function model(texts: string[]) {
  const asked: unknown[] = [];
  const map = new DatabaseMapModel({
    repository: {} as never,
    operationsModel: {} as never,
    catalogModel: {} as never,
    refreshCollections: async () => {},
    favoriteQueriesModel: {
      getAll: async () => [
        { type: 'query', connectionId: 'c1', dbName: 'shop', code: 'db.a.find()', name: 'Mine' },
        { type: 'query', connectionId: 'c1', dbName: 'other', code: 'db.b.find()', name: 'Other' }
      ]
    } as never,
    operationLogsModel: {
      queryRequests: (input: unknown) => {
        asked.push(input);
        return texts;
      }
    } as never
  });
  return { map: map as unknown as QueryCode, asked };
}

describe('the Database Map query history', () => {
  it('reads the stored query texts of the profile and the database, with no window, and keeps the $lookup ones', async () => {
    const { map, asked } = model([
      'db.orders.aggregate([{ $lookup: { from: "users" } }])',
      'db.orders.find()'
    ]);
    expect(await map.queryCode('c1', 'shop')).toEqual([
      { code: 'db.a.find()', where: 'Mine' },
      { code: 'db.orders.aggregate([{ $lookup: { from: "users" } }])', where: 'history' }
    ]);
    expect(asked).toEqual([
      { connectionId: 'c1', database: 'shop', limit: 500, window: undefined }
    ]);
  });

  it('a history read that fails leaves the saved queries', async () => {
    const map = new DatabaseMapModel({
      repository: {} as never,
      operationsModel: {} as never,
      catalogModel: {} as never,
      refreshCollections: async () => {},
      favoriteQueriesModel: { getAll: async () => [] } as never,
      operationLogsModel: {
        queryRequests: () => {
          throw new Error('disk I/O error');
        }
      } as never
    }) as unknown as QueryCode;
    expect(await map.queryCode('c1', 'shop')).toEqual([]);
  });
});
