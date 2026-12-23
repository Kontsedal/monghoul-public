import { describe, expect, it } from 'bun:test';
import { redisMetadataOf } from '@sidecar/providers/redis/catalog/redisCatalogCache';

/** The stored counts of a cached Redis database, read back with no cast. */
describe('redisMetadataOf', () => {
  it('reads back the counts the catalog stored', () => {
    expect(redisMetadataOf({ keys: 12, expires: 3, source: 'info' })).toEqual({
      keys: 12,
      expires: 3,
      source: 'info'
    });
    expect(redisMetadataOf({ keys: 4, expires: 0, source: 'dbsize' })).toEqual({
      keys: 4,
      expires: 0,
      source: 'dbsize'
    });
  });

  it('reads a row with no known source, or no object, as no count', () => {
    const none = { keys: 0, expires: 0, source: 'none' as const };
    expect(redisMetadataOf({ keys: 12, expires: 3 })).toEqual(none);
    expect(redisMetadataOf({ keys: 12, expires: 3, source: 'guess' })).toEqual(none);
    expect(redisMetadataOf(null)).toEqual(none);
    expect(redisMetadataOf('12')).toEqual(none);
  });

  it('reads a count that is not a whole number of at least 0 as 0', () => {
    expect(redisMetadataOf({ keys: -1, expires: 1.5, source: 'info' })).toEqual({
      keys: 0,
      expires: 0,
      source: 'info'
    });
  });
});
