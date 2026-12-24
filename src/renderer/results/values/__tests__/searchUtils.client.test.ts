import {
  buildCellMatchKey,
  buildSearchIndex,
  computeColumnLeft,
  deepMatchesSearch,
  fieldMatchesSearch,
  findPageWithMatch,
  scrollColumnIntoView
} from '@renderer/results/values/searchUtils';
import { describe, expect, it } from 'vitest';

describe('deepMatchesSearch', () => {
  it('matches string value', () => {
    expect(deepMatchesSearch('hello world', 'hello')).toBe(true);
  });

  it('matches nested object key', () => {
    expect(deepMatchesSearch({ address: { city: 'NYC' } }, 'city')).toBe(true);
  });

  it('matches nested object value', () => {
    expect(deepMatchesSearch({ address: { city: 'NYC' } }, 'nyc')).toBe(true);
  });

  it('matches array item', () => {
    expect(deepMatchesSearch(['foo', 'bar', 'baz'], 'bar')).toBe(true);
  });

  it('returns false for no match', () => {
    expect(deepMatchesSearch({ name: 'Alice' }, 'bob')).toBe(false);
  });

  it('handles null/undefined', () => {
    expect(deepMatchesSearch(null, 'test')).toBe(false);
    expect(deepMatchesSearch(undefined, 'test')).toBe(false);
  });
});

describe('fieldMatchesSearch', () => {
  it('matches by key name', () => {
    expect(fieldMatchesSearch('email', 'user@example.com', 'email')).toBe(true);
  });

  it('matches by leaf value', () => {
    expect(fieldMatchesSearch('email', 'user@example.com', 'example.com')).toBe(true);
  });

  it('does not match expandable values', () => {
    expect(fieldMatchesSearch('data', { nested: true }, 'nested')).toBe(false);
  });
});

describe('findPageWithMatch', () => {
  const docs = [
    { name: 'Alice' },
    { name: 'Bob' },
    { name: 'Charlie' },
    { name: 'Alice Jr' },
    { name: 'Dave' },
    { name: 'Eve' }
  ];

  it('finds next page with match', () => {
    const result = findPageWithMatch(docs, 1, 'next', 2, 3, 'alice');
    expect(result).toBe(2); // page 2 has "Alice Jr"
  });

  it('wraps around to find match', () => {
    const result = findPageWithMatch(docs, 3, 'next', 2, 3, 'alice');
    expect(result).toBe(1); // wraps to page 1 which has "Alice"
  });

  it('returns null when no match exists', () => {
    const result = findPageWithMatch(docs, 1, 'next', 2, 3, 'xyz');
    expect(result).toBeNull();
  });
});

describe('computeColumnLeft', () => {
  it('computes offset for first column', () => {
    const columns = ['name', 'age'];
    const widths = new Map<string, number>();
    expect(computeColumnLeft(columns, widths, 40, 0, 100, 150)).toBe(40);
  });

  it('accumulates widths', () => {
    const columns = ['_id', 'name', 'age'];
    const widths = new Map([
      ['_id', 150],
      ['name', 200]
    ]);
    // idxWidth(40) + _id(150) + name(200) = 390
    expect(computeColumnLeft(columns, widths, 40, 2, 100, 150)).toBe(390);
  });
});

describe('scrollColumnIntoView', () => {
  const makeScrollEl = (scrollLeft = 0, clientWidth = 500) =>
    ({ scrollLeft, clientWidth }) as HTMLElement;

  it('does nothing for null scrollEl', () => {
    scrollColumnIntoView(null, ['a', 'b'], new Map(), 40, 1, 100, 150, new Map());
  });

  it('does nothing when targetCol is out of range', () => {
    const el = makeScrollEl();
    scrollColumnIntoView(el, ['a'], new Map(), 40, 5, 100, 150, new Map());
    expect(el.scrollLeft).toBe(0);
  });

  it('does nothing for pinned columns', () => {
    const el = makeScrollEl();
    const pinned = new Map([['a', 0]]);
    scrollColumnIntoView(el, ['a', 'b'], new Map(), 40, 0, 100, 150, pinned);
    expect(el.scrollLeft).toBe(0);
  });

  it('scrolls left when column is before viewport', () => {
    const el = makeScrollEl(300, 500);
    // column 0 left = 40 (idxWidth), which is < scrollLeft 300
    scrollColumnIntoView(el, ['name', 'age'], new Map(), 40, 0, 100, 150, new Map());
    expect(el.scrollLeft).toBe(0); // left(40) - idxWidth(40)
  });

  it('scrolls right when column is past viewport', () => {
    const el = makeScrollEl(0, 200);
    const widths = new Map([
      ['a', 100],
      ['b', 100]
    ]);
    // column 2 left = 40 + 100 + 100 = 240, colWidth = 100 (default)
    // 240 + 100 = 340 > 200 (viewRight) → scroll right
    scrollColumnIntoView(el, ['a', 'b', 'c'], widths, 40, 2, 100, 150, new Map());
    expect(el.scrollLeft).toBe(240 + 100 - 200); // 140
  });

  it('does not scroll when column is fully visible', () => {
    const el = makeScrollEl(0, 500);
    // column 0 left = 40, colWidth = 100 → fully within 0..500
    scrollColumnIntoView(el, ['name'], new Map(), 40, 0, 100, 150, new Map());
    expect(el.scrollLeft).toBe(0);
  });
});

describe('buildSearchIndex', () => {
  it('builds index with one text blob per document', () => {
    const docs = [{ name: 'Alice' }, { name: 'Bob' }];
    const index = buildSearchIndex(docs);
    expect(index.texts).toHaveLength(2);
  });

  it('matches returns boolean array', () => {
    const docs = [{ name: 'Alice' }, { name: 'Bob' }, { name: 'Alice Jr' }];
    const index = buildSearchIndex(docs);
    const matches = index.matches('alice');
    expect(matches).toEqual([true, false, true]);
  });

  it('matches nested values', () => {
    const docs = [{ address: { city: 'NYC' } }, { address: { city: 'LA' } }];
    const index = buildSearchIndex(docs);
    expect(index.matches('nyc')).toEqual([true, false]);
  });

  it('matches keys not just values', () => {
    const docs = [{ email: 'test@example.com' }, { name: 'Bob' }];
    const index = buildSearchIndex(docs);
    expect(index.matches('email')).toEqual([true, false]);
  });

  it('handles array values', () => {
    const docs = [{ tags: ['mongo', 'database'] }, { tags: ['redis'] }];
    const index = buildSearchIndex(docs);
    expect(index.matches('mongo')).toEqual([true, false]);
  });

  it('handles extended JSON types', () => {
    const docs = [{ _id: { $oid: 'abc123' } }, { _id: { $oid: 'def456' } }];
    const index = buildSearchIndex(docs);
    expect(index.matches('abc123')).toEqual([true, false]);
  });

  it('handles empty document array', () => {
    const index = buildSearchIndex([]);
    expect(index.texts).toHaveLength(0);
    expect(index.matches('anything')).toEqual([]);
  });

  it('handles null and undefined values', () => {
    const docs = [{ name: null }, { name: undefined }];
    const index = buildSearchIndex(docs);
    expect(index.texts).toHaveLength(2);
  });
});

describe('buildCellMatchKey', () => {
  it('returns matching column indices as comma-separated string', () => {
    const doc = { name: 'Alice', age: 30, city: 'NYC' };
    const columns = ['name', 'age', 'city'];
    const key = buildCellMatchKey(doc, columns, 'alice');
    expect(key).toBe('0');
  });

  it('returns multiple matching columns', () => {
    const doc = { name: 'Alice', alias: 'alice_wonder' };
    const columns = ['name', 'alias'];
    const key = buildCellMatchKey(doc, columns, 'alice');
    expect(key).toBe('0,1');
  });

  it('returns empty string for no matches', () => {
    const doc = { name: 'Bob' };
    const columns = ['name'];
    expect(buildCellMatchKey(doc, columns, 'xyz')).toBe('');
  });

  it('matches column name itself', () => {
    const doc = { name: 'Bob' };
    const columns = ['name'];
    expect(buildCellMatchKey(doc, columns, 'name')).toBe('0');
  });
});

describe('findPageWithMatch with SearchIndex', () => {
  const docs = [
    { name: 'Alice' },
    { name: 'Bob' },
    { name: 'Charlie' },
    { name: 'Alice Jr' },
    { name: 'Dave' },
    { name: 'Eve' }
  ];

  it('finds next page using index', () => {
    const index = buildSearchIndex(docs);
    const result = findPageWithMatch(docs, 1, 'next', 2, 3, 'alice', index);
    expect(result).toBe(2);
  });

  it('wraps around using index', () => {
    const index = buildSearchIndex(docs);
    const result = findPageWithMatch(docs, 3, 'next', 2, 3, 'alice', index);
    expect(result).toBe(1);
  });

  it('returns null when no match using index', () => {
    const index = buildSearchIndex(docs);
    const result = findPageWithMatch(docs, 1, 'next', 2, 3, 'xyz', index);
    expect(result).toBeNull();
  });

  it('produces same results as non-indexed version', () => {
    const index = buildSearchIndex(docs);
    const withIndex = findPageWithMatch(docs, 1, 'next', 2, 3, 'alice', index);
    const without = findPageWithMatch(docs, 1, 'next', 2, 3, 'alice');
    expect(withIndex).toBe(without);
  });
});
