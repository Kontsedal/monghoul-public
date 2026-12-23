import { describe, expect, it } from 'bun:test';
import { collectionInfosFrom } from '@sidecar/providers/mongodb/catalog/catalogReads';

/** The tree's rows for a `listCollections` answer keep the collection type. */
describe('collectionInfosFrom', () => {
  it('keeps a view and a time-series type, and reads anything else as a collection', () => {
    const infos = collectionInfosFrom([
      { name: 'b_view', type: 'view' },
      { name: 'a', type: 'collection' },
      { name: 'metrics', type: 'timeseries' },
      { name: 'odd', type: 'something-new' },
      { name: 'untyped' }
    ]);
    expect(infos.map((i) => [i.name, i.type])).toEqual([
      ['a', 'collection'],
      ['b_view', 'view'],
      ['metrics', 'timeseries'],
      ['odd', 'collection'],
      ['untyped', 'collection']
    ]);
  });
});
