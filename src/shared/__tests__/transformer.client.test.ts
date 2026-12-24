import { transformer } from '@shared/transformer';
import { describe, expect, it } from 'vitest';

// serialize

describe('transformer.serialize', () => {
  describe('primitives and nullish values', () => {
    it('returns null unchanged', () => {
      expect(transformer.serialize(null)).toBeNull();
    });

    it('returns undefined unchanged', () => {
      expect(transformer.serialize(undefined)).toBeUndefined();
    });

    it('returns a string unchanged', () => {
      expect(transformer.serialize('hello')).toBe('hello');
    });

    it('returns a number unchanged', () => {
      expect(transformer.serialize(42)).toBe(42);
    });

    it('returns zero unchanged', () => {
      expect(transformer.serialize(0)).toBe(0);
    });

    it('returns a boolean true unchanged', () => {
      expect(transformer.serialize(true)).toBe(true);
    });

    it('returns a boolean false unchanged', () => {
      expect(transformer.serialize(false)).toBe(false);
    });
  });

  describe('Date serialization', () => {
    it('converts a Date to a __date object', () => {
      const date = new Date('2024-01-15T12:00:00.000Z');
      expect(transformer.serialize(date)).toEqual({ __date: '2024-01-15T12:00:00.000Z' });
    });

    it('preserves the exact ISO string from toISOString()', () => {
      const date = new Date('2000-06-30T23:59:59.999Z');
      const result = transformer.serialize(date) as Record<string, unknown>;
      expect(result['__date']).toBe(date.toISOString());
    });

    it('handles the epoch date', () => {
      const epoch = new Date(0);
      const result = transformer.serialize(epoch) as Record<string, unknown>;
      expect(result['__date']).toBe('1970-01-01T00:00:00.000Z');
    });
  });

  describe('plain objects — lazy-copy behaviour', () => {
    it('returns the same reference when no values change', () => {
      const obj = { a: 1, b: 'text', c: true };
      expect(transformer.serialize(obj)).toBe(obj);
    });

    it('returns a new object when a value changes (date in first key)', () => {
      const date = new Date('2024-01-01T00:00:00.000Z');
      const obj = { d: date, b: 'unchanged' };
      const result = transformer.serialize(obj) as Record<string, unknown>;
      expect(result).not.toBe(obj);
      expect(result['d']).toEqual({ __date: date.toISOString() });
      expect(result['b']).toBe('unchanged');
    });

    it('returns a new object when a value changes (date in middle key)', () => {
      const date = new Date('2024-06-01T00:00:00.000Z');
      const obj = { a: 1, d: date, c: 'after' };
      const result = transformer.serialize(obj) as Record<string, unknown>;
      expect(result).not.toBe(obj);
      expect(result['a']).toBe(1);
      expect(result['d']).toEqual({ __date: date.toISOString() });
      expect(result['c']).toBe('after');
    });

    it('returns a new object when a value changes (date in last key)', () => {
      const date = new Date('2024-12-31T00:00:00.000Z');
      const obj = { a: 1, b: 2, d: date };
      const result = transformer.serialize(obj) as Record<string, unknown>;
      expect(result).not.toBe(obj);
      expect(result['a']).toBe(1);
      expect(result['b']).toBe(2);
      expect(result['d']).toEqual({ __date: date.toISOString() });
    });

    it('handles empty objects', () => {
      const obj = {};
      expect(transformer.serialize(obj)).toBe(obj);
    });
  });

  describe('arrays — lazy-copy behaviour', () => {
    it('returns the same reference when no elements change', () => {
      const arr = [1, 'two', true, null];
      expect(transformer.serialize(arr)).toBe(arr);
    });

    it('returns a new array when the first element is a Date', () => {
      const date = new Date('2024-03-01T00:00:00.000Z');
      const arr = [date, 'after'];
      const result = transformer.serialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toEqual({ __date: date.toISOString() });
      expect(result[1]).toBe('after');
    });

    it('returns a new array when a middle element is a Date', () => {
      const date = new Date('2024-03-15T00:00:00.000Z');
      const arr = [1, date, 3];
      const result = transformer.serialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toBe(1);
      expect(result[1]).toEqual({ __date: date.toISOString() });
      expect(result[2]).toBe(3);
    });

    it('returns a new array when the last element is a Date', () => {
      const date = new Date('2024-03-31T00:00:00.000Z');
      const arr = [1, 2, date];
      const result = transformer.serialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toBe(1);
      expect(result[1]).toBe(2);
      expect(result[2]).toEqual({ __date: date.toISOString() });
    });

    it('handles an empty array', () => {
      const arr: unknown[] = [];
      expect(transformer.serialize(arr)).toBe(arr);
    });

    it('serializes every Date in a multi-Date array', () => {
      const d1 = new Date('2024-01-01T00:00:00.000Z');
      const d2 = new Date('2024-06-01T00:00:00.000Z');
      const arr = [d1, d2];
      const result = transformer.serialize(arr) as unknown[];
      expect(result[0]).toEqual({ __date: d1.toISOString() });
      expect(result[1]).toEqual({ __date: d2.toISOString() });
    });
  });

  describe('nested structures', () => {
    it('serializes a Date nested inside an object', () => {
      const date = new Date('2024-05-20T10:00:00.000Z');
      const input = { user: { createdAt: date, name: 'Alice' } };
      const result = transformer.serialize(input) as any;
      expect(result.user.createdAt).toEqual({ __date: date.toISOString() });
      expect(result.user.name).toBe('Alice');
    });

    it('serializes a Date nested inside an array inside an object', () => {
      const date = new Date('2024-07-04T00:00:00.000Z');
      const input = { items: [1, date, 3] };
      const result = transformer.serialize(input) as any;
      expect(result.items[1]).toEqual({ __date: date.toISOString() });
    });

    it('serializes Dates in an array of objects', () => {
      const d1 = new Date('2024-01-01T00:00:00.000Z');
      const d2 = new Date('2024-02-01T00:00:00.000Z');
      const input = [{ ts: d1 }, { ts: d2 }];
      const result = transformer.serialize(input) as any[];
      expect(result[0].ts).toEqual({ __date: d1.toISOString() });
      expect(result[1].ts).toEqual({ __date: d2.toISOString() });
    });

    it('returns same references when a plain nested object has no dates', () => {
      const inner = { x: 1 };
      const outer = { inner };
      const result = transformer.serialize(outer) as any;
      // No dates anywhere — lazy copy must preserve both references
      expect(result).toBe(outer);
      expect(result.inner).toBe(inner);
    });
  });
});

// deserialize

describe('transformer.deserialize', () => {
  describe('primitives and nullish values', () => {
    it('returns null unchanged', () => {
      expect(transformer.deserialize(null)).toBeNull();
    });

    it('returns undefined unchanged', () => {
      expect(transformer.deserialize(undefined)).toBeUndefined();
    });

    it('returns a string unchanged', () => {
      expect(transformer.deserialize('hello')).toBe('hello');
    });

    it('returns a number unchanged', () => {
      expect(transformer.deserialize(99)).toBe(99);
    });

    it('returns zero unchanged', () => {
      expect(transformer.deserialize(0)).toBe(0);
    });

    it('returns true unchanged', () => {
      expect(transformer.deserialize(true)).toBe(true);
    });

    it('returns false unchanged', () => {
      expect(transformer.deserialize(false)).toBe(false);
    });
  });

  describe('Date deserialization', () => {
    it('converts a __date object to a Date', () => {
      const isoString = '2024-01-15T12:00:00.000Z';
      const result = transformer.deserialize({ __date: isoString });
      expect(result).toBeInstanceOf(Date);
      expect((result as Date).toISOString()).toBe(isoString);
    });

    it('converts the epoch __date string to epoch Date', () => {
      const result = transformer.deserialize({ __date: '1970-01-01T00:00:00.000Z' });
      expect(result).toBeInstanceOf(Date);
      expect((result as Date).getTime()).toBe(0);
    });

    it('does NOT treat a __date object with extra keys as a Date', () => {
      const input = { __date: '2024-01-01T00:00:00.000Z', extra: 'field' };
      const result = transformer.deserialize(input);
      // Two keys → plain object, not converted
      expect(result).not.toBeInstanceOf(Date);
      expect(result).toEqual(input);
    });

    it('does NOT convert a __date object whose value is not a string', () => {
      // The guard checks typeof obj[DK] === 'string'
      const input = { __date: 12345 };
      const result = transformer.deserialize(input);
      expect(result).not.toBeInstanceOf(Date);
    });
  });

  describe('plain objects — lazy-copy behaviour', () => {
    it('returns the same reference when no values change', () => {
      const obj = { a: 1, b: 'text', c: true };
      expect(transformer.deserialize(obj)).toBe(obj);
    });

    it('returns a new object when the first value is a __date token', () => {
      const isoString = '2024-04-01T00:00:00.000Z';
      const obj = { d: { __date: isoString }, other: 'value' };
      const result = transformer.deserialize(obj) as Record<string, unknown>;
      expect(result).not.toBe(obj);
      expect(result['d']).toBeInstanceOf(Date);
      expect((result['d'] as Date).toISOString()).toBe(isoString);
      expect(result['other']).toBe('value');
    });

    it('returns a new object when the last value is a __date token', () => {
      const isoString = '2024-11-11T00:00:00.000Z';
      const obj = { a: 1, b: 2, d: { __date: isoString } };
      const result = transformer.deserialize(obj) as Record<string, unknown>;
      expect(result).not.toBe(obj);
      expect(result['a']).toBe(1);
      expect(result['b']).toBe(2);
      expect(result['d']).toBeInstanceOf(Date);
    });

    it('handles an empty object', () => {
      const obj = {};
      expect(transformer.deserialize(obj)).toBe(obj);
    });
  });

  describe('arrays — lazy-copy behaviour', () => {
    it('returns the same reference when no elements change', () => {
      const arr = [1, 'two', true, null];
      expect(transformer.deserialize(arr)).toBe(arr);
    });

    it('returns a new array when the first element is a __date token', () => {
      const isoString = '2024-01-01T00:00:00.000Z';
      const arr = [{ __date: isoString }, 'after'];
      const result = transformer.deserialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toBeInstanceOf(Date);
      expect(result[1]).toBe('after');
    });

    it('returns a new array when a middle element is a __date token', () => {
      const isoString = '2024-06-15T00:00:00.000Z';
      const arr = [1, { __date: isoString }, 3];
      const result = transformer.deserialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toBe(1);
      expect(result[1]).toBeInstanceOf(Date);
      expect(result[2]).toBe(3);
    });

    it('returns a new array when the last element is a __date token', () => {
      const isoString = '2024-09-30T00:00:00.000Z';
      const arr = [1, 2, { __date: isoString }];
      const result = transformer.deserialize(arr) as unknown[];
      expect(result).not.toBe(arr);
      expect(result[0]).toBe(1);
      expect(result[1]).toBe(2);
      expect(result[2]).toBeInstanceOf(Date);
    });

    it('handles an empty array', () => {
      const arr: unknown[] = [];
      expect(transformer.deserialize(arr)).toBe(arr);
    });

    it('deserializes every __date token in a multi-date array', () => {
      const arr = [{ __date: '2024-01-01T00:00:00.000Z' }, { __date: '2024-07-04T00:00:00.000Z' }];
      const result = transformer.deserialize(arr) as unknown[];
      expect(result[0]).toBeInstanceOf(Date);
      expect(result[1]).toBeInstanceOf(Date);
      expect((result[0] as Date).toISOString()).toBe('2024-01-01T00:00:00.000Z');
      expect((result[1] as Date).toISOString()).toBe('2024-07-04T00:00:00.000Z');
    });
  });

  describe('nested structures', () => {
    it('deserializes a __date token nested inside an object', () => {
      const isoString = '2024-05-20T10:00:00.000Z';
      const input = { user: { createdAt: { __date: isoString }, name: 'Alice' } };
      const result = transformer.deserialize(input) as any;
      expect(result.user.createdAt).toBeInstanceOf(Date);
      expect(result.user.createdAt.toISOString()).toBe(isoString);
      expect(result.user.name).toBe('Alice');
    });

    it('deserializes __date tokens inside an array nested in an object', () => {
      const isoString = '2024-07-04T00:00:00.000Z';
      const input = { items: [1, { __date: isoString }, 3] };
      const result = transformer.deserialize(input) as any;
      expect(result.items[1]).toBeInstanceOf(Date);
      expect(result.items[1].toISOString()).toBe(isoString);
    });

    it('deserializes __date tokens in an array of objects', () => {
      const input = [
        { ts: { __date: '2024-01-01T00:00:00.000Z' } },
        { ts: { __date: '2024-02-01T00:00:00.000Z' } }
      ];
      const result = transformer.deserialize(input) as any[];
      expect(result[0].ts).toBeInstanceOf(Date);
      expect(result[1].ts).toBeInstanceOf(Date);
    });

    it('returns same references when a plain nested object has no __date tokens', () => {
      const inner = { x: 1 };
      const outer = { inner };
      const result = transformer.deserialize(outer) as any;
      expect(result).toBe(outer);
      expect(result.inner).toBe(inner);
    });
  });
});

// Round-trip: serialize → deserialize

describe('transformer round-trip (serialize then deserialize)', () => {
  it('round-trips a standalone Date', () => {
    const original = new Date('2024-03-14T15:09:26.535Z');
    const serialized = transformer.serialize(original);
    const restored = transformer.deserialize(serialized);
    expect(restored).toBeInstanceOf(Date);
    expect((restored as Date).toISOString()).toBe(original.toISOString());
  });

  it('round-trips an object containing dates', () => {
    const original = {
      createdAt: new Date('2024-01-01T00:00:00.000Z'),
      name: 'test',
      count: 42,
      active: true
    };
    const serialized = transformer.serialize(original);
    const restored = transformer.deserialize(serialized) as typeof original;
    expect(restored.createdAt).toBeInstanceOf(Date);
    expect(restored.createdAt.toISOString()).toBe(original.createdAt.toISOString());
    expect(restored.name).toBe('test');
    expect(restored.count).toBe(42);
    expect(restored.active).toBe(true);
  });

  it('round-trips an array of dates', () => {
    const original = [new Date('2024-01-01T00:00:00.000Z'), new Date('2024-06-15T12:30:00.000Z')];
    const serialized = transformer.serialize(original);
    const restored = transformer.deserialize(serialized) as Date[];
    expect(restored[0]).toBeInstanceOf(Date);
    expect(restored[1]).toBeInstanceOf(Date);
    expect(restored[0]!.toISOString()).toBe(original[0]!.toISOString());
    expect(restored[1]!.toISOString()).toBe(original[1]!.toISOString());
  });

  it('round-trips a deeply nested structure with dates', () => {
    const original = {
      users: [
        { id: 1, createdAt: new Date('2024-01-01T00:00:00.000Z'), tags: ['admin'] },
        { id: 2, createdAt: new Date('2024-06-01T00:00:00.000Z'), tags: ['user'] }
      ],
      meta: { generated: new Date('2024-07-01T00:00:00.000Z') }
    };
    const serialized = transformer.serialize(original);
    const restored = transformer.deserialize(serialized) as typeof original;
    expect(restored.users[0]!.createdAt).toBeInstanceOf(Date);
    expect(restored.users[0]!.createdAt.toISOString()).toBe(
      original.users[0]!.createdAt.toISOString()
    );
    expect(restored.users[1]!.createdAt).toBeInstanceOf(Date);
    expect(restored.users[1]!.createdAt.toISOString()).toBe(
      original.users[1]!.createdAt.toISOString()
    );
    expect(restored.meta.generated).toBeInstanceOf(Date);
    expect(restored.meta.generated.toISOString()).toBe(original.meta.generated.toISOString());
    // Non-date fields survive unchanged
    expect(restored.users[0]!.id).toBe(1);
    expect(restored.users[0]!.tags).toEqual(['admin']);
  });

  it('round-trips a plain object with no dates (preserves references)', () => {
    const original = { a: 1, b: 'hello', c: false };
    const serialized = transformer.serialize(original);
    // No dates → same reference returned
    expect(serialized).toBe(original);
    const restored = transformer.deserialize(serialized);
    expect(restored).toBe(original);
  });

  it('round-trips null', () => {
    expect(transformer.deserialize(transformer.serialize(null))).toBeNull();
  });

  it('round-trips undefined', () => {
    expect(transformer.deserialize(transformer.serialize(undefined))).toBeUndefined();
  });

  it('round-trips a plain number', () => {
    expect(transformer.deserialize(transformer.serialize(3.14))).toBe(3.14);
  });

  it('round-trips a plain string', () => {
    expect(transformer.deserialize(transformer.serialize('hello world'))).toBe('hello world');
  });
});

describe('a document whose keys look like the transformer’s own', () => {
  const cross = (value: unknown) =>
    transformer.deserialize(JSON.parse(JSON.stringify(transformer.serialize(value))));

  it('crosses a field named __date as a field, not as a Date', () => {
    const docs = [
      { __date: '2024-01-15T12:00:00.000Z' },
      { __date: 'not a date' },
      { __date: 5 },
      { __date: '2024-01-15T12:00:00.000Z', other: 1 },
      { meta: { __date: '2024-01-15T12:00:00.000Z' } },
      { list: [{ __date: 'x' }, { __plain: { __date: 'y' } }] },
      { __plain: 1 },
      { __plain: { a: 1 } },
      { __plain: { __plain: {} } },
      [{ __date: { __date: 'z' } }]
    ];
    for (const doc of docs) expect(cross(doc)).toEqual(doc);
  });

  it('still crosses a real Date beside and inside such a field', () => {
    const when = new Date('2024-01-15T12:00:00.000Z');
    const crossed = cross({ __date: when, inner: { __plain: when } }) as {
      __date: unknown;
      inner: { __plain: unknown };
    };
    expect(crossed.__date).toBeInstanceOf(Date);
    expect(crossed.inner.__plain).toBeInstanceOf(Date);
    expect((crossed.__date as Date).toISOString()).toBe(when.toISOString());
  });
});
