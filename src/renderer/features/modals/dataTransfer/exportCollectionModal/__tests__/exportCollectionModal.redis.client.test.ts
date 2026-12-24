import {
  MAX_KEYS_TEXT,
  maxKeysProblem,
  redisExportFileName,
  redisTypeOptions
} from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.redis';
import { describe, expect, it } from 'vitest';

describe('the Redis export helpers', () => {
  it('a key limit is empty, or a whole number from 1 to 1,000,000', () => {
    for (const ok of ['', '  ', '1', ' 42 ', '1000000']) expect(maxKeysProblem(ok), ok).toBeNull();
    for (const bad of ['0', '01', '-1', '1.5', '1e3', 'ten', '1000001']) {
      expect(maxKeysProblem(bad), bad).toBe(MAX_KEYS_TEXT);
    }
  });

  it('the file name is the profile and the database, safe for a file system', () => {
    expect(redisExportFileName('Sessions', 0)).toBe('Sessions-db0-keys');
    expect(redisExportFileName('a/b:c*?', 12)).toBe('a-b-c-db12-keys');
    expect(redisExportFileName('', 3)).toBe('redis-db3-keys');
  });

  it("the types are the browser's, with a module type of the tab added", () => {
    expect(redisTypeOptions('hash').map((one) => one.value)).toEqual([
      '',
      'string',
      'hash',
      'list',
      'set',
      'zset',
      'stream',
      'ReJSON-RL'
    ]);
    expect(redisTypeOptions('MBbloom--').at(-1)).toEqual({
      value: 'MBbloom--',
      label: 'MBbloom--'
    });
  });
});
