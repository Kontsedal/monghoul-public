import { collectionTabTitle } from '@renderer/data/writes/tabs';
import { describe, expect, it } from 'vitest';

describe('collectionTabTitle', () => {
  it('names the connection, the database and the collection', () => {
    expect(collectionTabTitle('Local', 'shop', 'orders')).toBe('Local:shop:orders');
  });

  it('leaves out the part of a connection with no name', () => {
    expect(collectionTabTitle(undefined, 'shop', 'orders')).toBe('shop:orders');
    expect(collectionTabTitle('', 'shop', 'orders')).toBe('shop:orders');
  });
});
