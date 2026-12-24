import { describe, expect, it } from 'bun:test';
import type { DocumentGenerationConfig, FieldNode, PrimitiveValueConfig } from '@shared/types';
import {
  generateArrayFromConfig,
  generateDocumentFromTree,
  generateFieldNodeValue,
  generateObjectValue,
  generatePrimitiveValue,
  parseLiteralValue,
  resolveFakerMethod
} from '@sidecar/dataTransfer/generate/dataGenerator';
import { ObjectId } from 'mongodb';

describe('parseLiteralValue', () => {
  it('returns null for empty string', () => {
    expect(parseLiteralValue('', 'string')).toBeNull();
  });

  it('returns null for null input', () => {
    expect(parseLiteralValue(null as any, 'string')).toBeNull();
  });

  it('returns null for undefined input', () => {
    expect(parseLiteralValue(undefined as any, 'string')).toBeNull();
  });

  it('returns the string as-is for string type', () => {
    expect(parseLiteralValue('hello', 'string')).toBe('hello');
  });

  it('parses valid number', () => {
    expect(parseLiteralValue('42', 'number')).toBe(42);
    expect(parseLiteralValue('3.14', 'double')).toBe(3.14);
    expect(parseLiteralValue('-10', 'int32')).toBe(-10);
    expect(parseLiteralValue('0', 'long')).toBe(0);
  });

  it('returns null for invalid number', () => {
    expect(parseLiteralValue('not-a-number', 'number')).toBeNull();
  });

  it('parses boolean true values', () => {
    expect(parseLiteralValue('true', 'boolean')).toBe(true);
    expect(parseLiteralValue('TRUE', 'boolean')).toBe(true);
    expect(parseLiteralValue('1', 'boolean')).toBe(true);
  });

  it('parses boolean false values', () => {
    expect(parseLiteralValue('false', 'boolean')).toBe(false);
    expect(parseLiteralValue('0', 'boolean')).toBe(false);
    expect(parseLiteralValue('anything', 'boolean')).toBe(false);
  });

  it('parses date string', () => {
    const result = parseLiteralValue('2024-01-15', 'date');
    expect(result).toBeInstanceOf(Date);
    expect(result.getFullYear()).toBe(2024);
  });

  it('returns Date for invalid date string', () => {
    const result = parseLiteralValue('not-a-date', 'date');
    expect(result).toBeInstanceOf(Date);
  });

  it('parses valid ObjectId string', () => {
    const hex = '507f1f77bcf86cd799439011';
    const result = parseLiteralValue(hex, 'objectId');
    expect(result).toBeInstanceOf(ObjectId);
    expect(result.toHexString()).toBe(hex);
  });

  it('returns new ObjectId for invalid ObjectId string', () => {
    const result = parseLiteralValue('not-an-objectid', 'objectId');
    expect(result).toBeInstanceOf(ObjectId);
  });

  it('parses JSON object string', () => {
    const result = parseLiteralValue('{"a":1}', 'object');
    expect(result).toEqual({ a: 1 });
  });

  it('returns empty object for invalid JSON object', () => {
    const result = parseLiteralValue('not json', 'object');
    expect(result).toEqual({});
  });

  it('parses JSON array string', () => {
    const result = parseLiteralValue('[1,2,3]', 'array');
    expect(result).toEqual([1, 2, 3]);
  });

  it('splits comma-separated string as array fallback', () => {
    const result = parseLiteralValue('a, b, c', 'array');
    expect(result).toEqual(['a', 'b', 'c']);
  });

  it('returns value as-is for unknown type', () => {
    expect(parseLiteralValue('raw', 'custom')).toBe('raw');
  });
});

describe('generatePrimitiveValue', () => {
  it('returns default value when no config provided', () => {
    expect(generatePrimitiveValue('string')).toBe('');
    expect(generatePrimitiveValue('number')).toBe(0);
    expect(generatePrimitiveValue('boolean')).toBe(false);
    expect(generatePrimitiveValue('date')).toBeInstanceOf(Date);
    expect(generatePrimitiveValue('objectId')).toBeInstanceOf(ObjectId);
  });

  it('handles literal mode', () => {
    const config: PrimitiveValueConfig = { mode: 'literal', literalValue: '42' };
    expect(generatePrimitiveValue('number', config)).toBe(42);
  });

  it('handles literal mode with empty value', () => {
    const config: PrimitiveValueConfig = { mode: 'literal', literalValue: '' };
    expect(generatePrimitiveValue('string', config)).toBeNull();
  });

  it('handles list mode', () => {
    const config: PrimitiveValueConfig = { mode: 'list', valueList: ['a', 'b', 'c'] };
    const result = generatePrimitiveValue('string', config);
    expect(['a', 'b', 'c']).toContain(result);
  });

  it('handles list mode with empty list', () => {
    const config: PrimitiveValueConfig = { mode: 'list', valueList: [] };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });

  it('handles list mode without valueList', () => {
    const config: PrimitiveValueConfig = { mode: 'list' };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });

  it('handles range mode for numbers', () => {
    const config: PrimitiveValueConfig = {
      mode: 'range',
      numberRange: { min: 10, max: 20, decimals: 0 }
    };
    const result = generatePrimitiveValue('number', config);
    expect(result).toBeGreaterThanOrEqual(10);
    expect(result).toBeLessThan(20);
    expect(Number.isInteger(result)).toBe(true);
  });

  it('handles range mode with decimals', () => {
    const config: PrimitiveValueConfig = {
      mode: 'range',
      numberRange: { min: 0, max: 1, decimals: 2 }
    };
    const result = generatePrimitiveValue('number', config);
    expect(result).toBeGreaterThanOrEqual(0);
    expect(result).toBeLessThanOrEqual(1);
    const decimalPart = result.toString().split('.')[1];
    if (decimalPart) {
      expect(decimalPart.length).toBeLessThanOrEqual(2);
    }
  });

  it('returns default for range mode with non-number type', () => {
    const config: PrimitiveValueConfig = {
      mode: 'range',
      numberRange: { min: 0, max: 10 }
    };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });

  it('handles faker mode', () => {
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'person',
      fakerMethod: 'firstName'
    };
    const result = generatePrimitiveValue('string', config);
    expect(typeof result).toBe('string');
    expect(result.length).toBeGreaterThan(0);
  });

  it('returns default for unknown mode', () => {
    const config: PrimitiveValueConfig = { mode: 'unknown' as any };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });
});

describe('generateObjectValue', () => {
  it('returns empty object for empty children', () => {
    expect(generateObjectValue([])).toEqual({});
  });

  it('generates object from enabled children', () => {
    const children: FieldNode[] = [
      {
        id: '1',
        name: 'name',
        type: 'string',
        enabled: true,
        nullProbability: 0,
        valueConfig: { mode: 'literal', literalValue: 'Alice' }
      },
      {
        id: '2',
        name: 'age',
        type: 'number',
        enabled: true,
        nullProbability: 0,
        valueConfig: { mode: 'literal', literalValue: '30' }
      }
    ];
    const result = generateObjectValue(children);
    expect(result['name']).toBe('Alice');
    expect(result['age']).toBe(30);
  });

  it('skips disabled children', () => {
    const children: FieldNode[] = [
      {
        id: '1',
        name: 'visible',
        type: 'string',
        enabled: true,
        nullProbability: 0,
        valueConfig: { mode: 'literal', literalValue: 'yes' }
      },
      {
        id: '2',
        name: 'hidden',
        type: 'string',
        enabled: false,
        nullProbability: 0,
        valueConfig: { mode: 'literal', literalValue: 'no' }
      }
    ];
    const result = generateObjectValue(children);
    expect(result['visible']).toBe('yes');
    expect(result['hidden']).toBeUndefined();
  });
});

describe('generateArrayFromConfig — closeRing', () => {
  /**
   * The one place an element is not independent of the others.
   *
   * A GeoJSON linear ring has to close (the first vertex repeated as the last), and everything else
   * in `arrayConfig` draws each element on its own. Without the repeat, Mongo refuses a Polygon
   * insert with `Loop is not closed`.
   */
  const ring = {
    minLength: 3,
    maxLength: 3,
    elementType: 'array' as const,
    closeRing: true,
    nestedArrayConfig: {
      minLength: 2,
      maxLength: 2,
      elementType: 'number' as const,
      elementValueConfig: {
        mode: 'range' as const,
        numberRange: { min: -90, max: 90, decimals: 6 }
      }
    }
  };

  it('appends a copy of the first element, on top of the length', () => {
    const result = generateArrayFromConfig(ring);

    // FOUR, not three: the repeat is appended rather than folded into the length, so a caller
    // asking for 3 gets 3 distinct vertices and the 4 positions GeoJSON requires as a minimum.
    expect(result).toHaveLength(4);
    expect(result[3]).toEqual(result[0]);
  });

  it('hands the ring a COPY, not a second reference to the first position', () => {
    const result = generateArrayFromConfig(ring);

    expect(result[3]).not.toBe(result[0]);
    // Proof it is not aliased: mutating one must not move the other.
    (result[0] as number[])[0] = 12.5;
    expect((result[3] as number[])[0]).not.toBe(12.5);
  });

  it('leaves an ordinary array alone when the flag is absent', () => {
    const { closeRing: _closeRing, ...open } = ring;

    expect(generateArrayFromConfig(open)).toHaveLength(3);
  });

  it('adds nothing to an empty array', () => {
    // A zero-length draw has no first element to repeat, and pushing `undefined` would put a
    // `null` position into a geometry, which is worse than the short ring.
    expect(generateArrayFromConfig({ ...ring, minLength: 0, maxLength: 0 })).toEqual([]);
  });

  it('repeats a primitive first element too', () => {
    const result = generateArrayFromConfig({
      minLength: 2,
      maxLength: 2,
      elementType: 'number',
      closeRing: true,
      elementValueConfig: { mode: 'range', numberRange: { min: 0, max: 1000, decimals: 0 } }
    });

    expect(result).toHaveLength(3);
    expect(result[2]).toBe(result[0]);
  });
});

describe('generateArrayFromConfig — elementValueConfigByIndex', () => {
  /**
   * An array whose members are not interchangeable.
   *
   * `elementValueConfig` describes every element alike, which is right for a list and wrong for a
   * TUPLE. A GeoJSON position is `[longitude, latitude]` with legal ranges of +-180 and +-90. With
   * one shared config both members took the narrower range, so a generated longitude never
   * exceeded 90 degrees. Every 2dsphere index accepted it, so the data was legal and wrong.
   */
  const position = {
    minLength: 2,
    maxLength: 2,
    elementType: 'number' as const,
    elementValueConfig: {
      mode: 'range' as const,
      numberRange: { min: -90, max: 90, decimals: 6 }
    },
    elementValueConfigByIndex: [
      { mode: 'range' as const, numberRange: { min: -180, max: 180, decimals: 6 } },
      { mode: 'range' as const, numberRange: { min: -90, max: 90, decimals: 6 } }
    ]
  };

  it('draws each position from its own range', () => {
    // 400 draws rather than one: the ranges OVERLAP, so a single pair proves nothing (a longitude
    // of 12 is legal under both configs). What separates them is a longitude past 90, which the
    // shared config could never produce.
    let sawWideLongitude = false;

    for (let i = 0; i < 400; i++) {
      const [longitude, latitude] = generateArrayFromConfig(position) as number[];

      expect(longitude).toBeGreaterThanOrEqual(-180);
      expect(longitude).toBeLessThanOrEqual(180);
      expect(latitude).toBeGreaterThanOrEqual(-90);
      expect(latitude).toBeLessThanOrEqual(90);

      if (Math.abs(longitude!) > 90) sawWideLongitude = true;
    }

    // Half the longitude range lies outside +-90, so 400 draws missing it entirely means the
    // per-position config is not being read at all.
    expect(sawWideLongitude).toBe(true);
  });

  it('falls back to the shared config past the end of the list', () => {
    const results = generateArrayFromConfig({
      minLength: 4,
      maxLength: 4,
      elementType: 'number',
      elementValueConfig: { mode: 'range', numberRange: { min: 1000, max: 1000, decimals: 0 } },
      elementValueConfigByIndex: [
        { mode: 'range', numberRange: { min: 1, max: 1, decimals: 0 } },
        { mode: 'range', numberRange: { min: 2, max: 2, decimals: 0 } }
      ]
    }) as number[];

    // A partial list configures a PREFIX. Positions 2 and 3 have no entry and take the shared
    // config, rather than falling to a default nobody wrote.
    expect(results).toEqual([1, 2, 1000, 1000]);
  });

  it('is ignored by a non-primitive element type', () => {
    const results = generateArrayFromConfig({
      minLength: 2,
      maxLength: 2,
      elementType: 'array',
      elementValueConfigByIndex: [
        { mode: 'range', numberRange: { min: 1, max: 1, decimals: 0 } },
        { mode: 'range', numberRange: { min: 2, max: 2, decimals: 0 } }
      ],
      nestedArrayConfig: {
        minLength: 1,
        maxLength: 1,
        elementType: 'number',
        elementValueConfig: { mode: 'range', numberRange: { min: 7, max: 7, decimals: 0 } }
      }
    });

    // Same reason `elementValueConfig` is: a nested array is configured by its own config, and a
    // primitive range cannot describe one.
    expect(results).toEqual([[7], [7]]);
  });
});

describe('generateArrayFromConfig', () => {
  it('returns empty array when no config', () => {
    expect(generateArrayFromConfig(undefined)).toEqual([]);
  });

  it('generates array of primitives', () => {
    const config = {
      minLength: 3,
      maxLength: 3,
      elementType: 'number' as const,
      elementValueConfig: { mode: 'literal' as const, literalValue: '42' }
    };
    const result = generateArrayFromConfig(config);
    expect(result).toHaveLength(3);
    expect(result.every((v: number) => v === 42)).toBe(true);
  });

  it('respects min/max length range', () => {
    const config = {
      minLength: 2,
      maxLength: 5,
      elementType: 'string' as const
    };
    const results = Array.from({ length: 50 }, () => generateArrayFromConfig(config));
    for (const arr of results) {
      expect(arr.length).toBeGreaterThanOrEqual(2);
      expect(arr.length).toBeLessThanOrEqual(5);
    }
  });

  it('generates array of objects', () => {
    const config = {
      minLength: 2,
      maxLength: 2,
      elementType: 'object' as const,
      elementChildren: [
        {
          id: '1',
          name: 'x',
          type: 'number' as const,
          enabled: true,
          nullProbability: 0,
          valueConfig: { mode: 'literal' as const, literalValue: '1' }
        }
      ]
    };
    const result = generateArrayFromConfig(config);
    expect(result).toHaveLength(2);
    expect(result[0]).toEqual({ x: 1 });
    expect(result[1]).toEqual({ x: 1 });
  });

  it('generates nested arrays', () => {
    const config = {
      minLength: 1,
      maxLength: 1,
      elementType: 'array' as const,
      nestedArrayConfig: {
        minLength: 2,
        maxLength: 2,
        elementType: 'number' as const,
        elementValueConfig: { mode: 'literal' as const, literalValue: '7' }
      }
    };
    const result = generateArrayFromConfig(config);
    expect(result).toHaveLength(1);
    expect(result[0]).toEqual([7, 7]);
  });

  it('generates null for unknown element type', () => {
    const config = {
      minLength: 1,
      maxLength: 1,
      elementType: 'unknown' as any
    };
    const result = generateArrayFromConfig(config);
    expect(result).toEqual([null]);
  });
});

describe('generateDocumentFromTree', () => {
  it('generates document from tree config', () => {
    const config: DocumentGenerationConfig = {
      fields: [
        {
          id: '1',
          name: 'name',
          type: 'string',
          enabled: true,
          nullProbability: 0,
          valueConfig: { mode: 'literal', literalValue: 'test' }
        },
        {
          id: '2',
          name: 'count',
          type: 'number',
          enabled: true,
          nullProbability: 0,
          valueConfig: { mode: 'literal', literalValue: '5' }
        }
      ]
    };
    const doc = generateDocumentFromTree(config);
    expect(doc['name']).toBe('test');
    expect(doc['count']).toBe(5);
  });

  it('skips disabled fields', () => {
    const config: DocumentGenerationConfig = {
      fields: [
        {
          id: '1',
          name: 'active',
          type: 'string',
          enabled: true,
          nullProbability: 0,
          valueConfig: { mode: 'literal', literalValue: 'yes' }
        },
        {
          id: '2',
          name: 'inactive',
          type: 'string',
          enabled: false,
          nullProbability: 0,
          valueConfig: { mode: 'literal', literalValue: 'no' }
        }
      ]
    };
    const doc = generateDocumentFromTree(config);
    expect(doc['active']).toBe('yes');
    expect('inactive' in doc).toBe(false);
  });

  it('handles nested object fields', () => {
    const config: DocumentGenerationConfig = {
      fields: [
        {
          id: '1',
          name: 'address',
          type: 'object',
          enabled: true,
          nullProbability: 0,
          children: [
            {
              id: '2',
              name: 'city',
              type: 'string',
              enabled: true,
              nullProbability: 0,
              valueConfig: { mode: 'literal', literalValue: 'NYC' }
            },
            {
              id: '3',
              name: 'zip',
              type: 'string',
              enabled: true,
              nullProbability: 0,
              valueConfig: { mode: 'literal', literalValue: '10001' }
            }
          ]
        }
      ]
    };
    const doc = generateDocumentFromTree(config);
    expect(doc['address']).toEqual({ city: 'NYC', zip: '10001' });
  });

  it('handles array fields', () => {
    const config: DocumentGenerationConfig = {
      fields: [
        {
          id: '1',
          name: 'tags',
          type: 'array',
          enabled: true,
          nullProbability: 0,
          arrayConfig: {
            minLength: 2,
            maxLength: 2,
            elementType: 'string',
            elementValueConfig: { mode: 'literal', literalValue: 'tag' }
          }
        }
      ]
    };
    const doc = generateDocumentFromTree(config);
    expect(doc['tags']).toEqual(['tag', 'tag']);
  });

  it('returns empty document for no enabled fields', () => {
    const config: DocumentGenerationConfig = { fields: [] };
    expect(generateDocumentFromTree(config)).toEqual({});
  });
});

describe('generateFieldNodeValue — null probability', () => {
  it('returns null when nullProbability is 100', () => {
    const node: FieldNode = {
      id: '1',
      name: 'test',
      type: 'string',
      enabled: true,
      nullProbability: 100,
      valueConfig: { mode: 'literal', literalValue: 'never' }
    };
    const results = Array.from({ length: 20 }, () => generateFieldNodeValue(node));
    expect(results.every((v) => v === null)).toBe(true);
  });

  it('never returns null when nullProbability is 0', () => {
    const node: FieldNode = {
      id: '1',
      name: 'test',
      type: 'string',
      enabled: true,
      nullProbability: 0,
      valueConfig: { mode: 'literal', literalValue: 'always' }
    };
    const results = Array.from({ length: 20 }, () => generateFieldNodeValue(node));
    expect(results.every((v) => v === 'always')).toBe(true);
  });

  it('returns null for unknown type', () => {
    const node: FieldNode = {
      id: '1',
      name: 'test',
      type: 'custom' as any,
      enabled: true,
      nullProbability: 0
    };
    expect(generateFieldNodeValue(node)).toBeNull();
  });
});

describe('resolveFakerMethod', () => {
  it('resolves direct faker method', () => {
    const result = resolveFakerMethod('person', 'firstName');
    expect(result).not.toBeNull();
    expect(typeof result!.fn).toBe('function');
  });

  it('resolves legacy category name → person', () => {
    const result = resolveFakerMethod('name', 'firstName');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves legacy category address → location', () => {
    const result = resolveFakerMethod('address', 'city');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves legacy method findName → fullName', () => {
    const result = resolveFakerMethod('name', 'findName');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
    expect(value.length).toBeGreaterThan(0);
  });

  it('resolves legacy internet.userName → internet.username', () => {
    const result = resolveFakerMethod('internet', 'userName');
    expect(result).not.toBeNull();
  });

  it('resolves legacy phone.phoneNumber → phone.number', () => {
    const result = resolveFakerMethod('phone', 'phoneNumber');
    expect(result).not.toBeNull();
  });

  it('resolves legacy company.companyName → company.name', () => {
    const result = resolveFakerMethod('company', 'companyName');
    expect(result).not.toBeNull();
  });

  it('resolves legacy company.bs → company.buzzPhrase', () => {
    const result = resolveFakerMethod('company', 'bs');
    expect(result).not.toBeNull();
  });

  it('resolves legacy color.color → color.human', () => {
    const result = resolveFakerMethod('color', 'color');
    expect(result).not.toBeNull();
  });

  it('resolves lorem methods', () => {
    for (const method of ['word', 'sentence', 'paragraph']) {
      const result = resolveFakerMethod('lorem', method);
      expect(result).not.toBeNull();
      const value = result!.fn.call(result!.ctx);
      expect(typeof value).toBe('string');
    }
  });

  it('resolves finance methods', () => {
    const result = resolveFakerMethod('finance', 'currencyCode');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves commerce methods', () => {
    const result = resolveFakerMethod('commerce', 'productName');
    expect(result).not.toBeNull();
  });

  it('resolves date methods', () => {
    const result = resolveFakerMethod('date', 'past');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(value).toBeInstanceOf(Date);
  });

  it('returns null for completely unknown category', () => {
    expect(resolveFakerMethod('nonexistent', 'method')).toBeNull();
  });

  it('returns null for unknown method on known category', () => {
    expect(resolveFakerMethod('person', 'nonexistentMethod')).toBeNull();
  });
});

describe('generatePrimitiveValue — object/array/unknown default types', () => {
  it('returns empty object for type "object" with no config', () => {
    expect(generatePrimitiveValue('object' as any)).toEqual({});
  });

  it('returns empty array for type "array" with no config', () => {
    expect(generatePrimitiveValue('array' as any)).toEqual([]);
  });

  it('returns null for unknown type with no config', () => {
    expect(generatePrimitiveValue('unknown_xyz' as any)).toBeNull();
  });
});

describe('generatePrimitiveValue faker mode — missing category or method', () => {
  it('returns default when fakerCategory is missing', () => {
    const config: PrimitiveValueConfig = { mode: 'faker', fakerMethod: 'firstName' };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });

  it('returns default when fakerMethod is missing', () => {
    const config: PrimitiveValueConfig = { mode: 'faker', fakerCategory: 'person' };
    expect(generatePrimitiveValue('string', config)).toBe('');
  });

  it('returns default value for number type when faker missing', () => {
    const config: PrimitiveValueConfig = { mode: 'faker' };
    expect(generatePrimitiveValue('number', config)).toBe(0);
  });
});

describe('generatePrimitiveValue faker mode — type conversion via convertToType', () => {
  it('converts faker string result to number type', () => {
    // finance.amount returns a string like "123.45"
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'finance',
      fakerMethod: 'amount'
    };
    const result = generatePrimitiveValue('number', config);
    expect(typeof result).toBe('number');
  });

  it('converts faker result to boolean type', () => {
    // lorem.word returns a non-empty string which is truthy
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'lorem',
      fakerMethod: 'word'
    };
    const result = generatePrimitiveValue('boolean', config);
    expect(typeof result).toBe('boolean');
  });

  it('converts faker date result (Date instance) to date type', () => {
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'date',
      fakerMethod: 'past'
    };
    const result = generatePrimitiveValue('date', config);
    expect(result).toBeInstanceOf(Date);
  });

  it('converts faker string result to date type when not a Date instance', () => {
    // A lorem word is not a Date, so asking for the date type exercises the `new Date(value)` path.
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'lorem',
      fakerMethod: 'word'
    };
    const result = generatePrimitiveValue('date', config);
    // Result is a Date (may be invalid, but still a Date object)
    expect(result).toBeInstanceOf(Date);
  });

  it('converts 24-char hex faker result to objectId type', () => {
    // A person's firstName is not 24-char hex, so the conversion falls through to the
    // `new ObjectId()` fallback.
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'person',
      fakerMethod: 'firstName'
    };
    const result = generatePrimitiveValue('objectId', config);
    expect(result).toBeInstanceOf(ObjectId);
  });

  it('returns non-number value as 0 for number conversion (non-string, non-number)', () => {
    // date.past returns a Date object; asking for 'number' type hits the non-number branch
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'date',
      fakerMethod: 'past'
    };
    const result = generatePrimitiveValue('number', config);
    expect(result).toBe(0);
  });

  it('returns 0 for string-to-number conversion when string is non-numeric', () => {
    // finance.currencyCode returns a 3-letter string like "USD", which is not a valid number.
    const config: PrimitiveValueConfig = {
      mode: 'faker',
      fakerCategory: 'finance',
      fakerMethod: 'currencyCode'
    };
    const result = generatePrimitiveValue('number', config);
    expect(result).toBe(0);
  });
});

describe('resolveFakerMethod — commerce category', () => {
  it('resolves commerce.price', () => {
    const result = resolveFakerMethod('commerce', 'price');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves commerce.department', () => {
    const result = resolveFakerMethod('commerce', 'department');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves commerce.productAdjective', () => {
    const result = resolveFakerMethod('commerce', 'productAdjective');
    expect(result).not.toBeNull();
  });

  it('resolves commerce.productMaterial', () => {
    const result = resolveFakerMethod('commerce', 'productMaterial');
    expect(result).not.toBeNull();
  });

  it('resolves commerce.product', () => {
    const result = resolveFakerMethod('commerce', 'product');
    expect(result).not.toBeNull();
  });

  it('resolves commerce.productDescription', () => {
    const result = resolveFakerMethod('commerce', 'productDescription');
    expect(result).not.toBeNull();
  });

  it('returns null for unknown commerce method', () => {
    expect(resolveFakerMethod('commerce', 'nonexistent')).toBeNull();
  });
});

describe('resolveFakerMethod — color category (lines 480-487)', () => {
  it('resolves color.rgb', () => {
    const result = resolveFakerMethod('color', 'rgb');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves color.space', () => {
    const result = resolveFakerMethod('color', 'space');
    expect(result).not.toBeNull();
  });

  it('resolves color.cssSupportedFunction', () => {
    const result = resolveFakerMethod('color', 'cssSupportedFunction');
    expect(result).not.toBeNull();
  });

  it('returns null for unmapped color method', () => {
    expect(resolveFakerMethod('color', 'totallyUnknown')).toBeNull();
  });
});

describe('resolveFakerMethod — color.color special fallback (lines 551-556)', () => {
  it('resolves color.color via special human fallback', () => {
    // `mapMethod` returns 'human' for 'color', but direct access may fail when `faker.color.color`
    // does not exist. The special fallback catches that.
    const result = resolveFakerMethod('color', 'color');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });
});

describe('resolveFakerMethod — finance category (lines 489-502)', () => {
  it('resolves finance.accountName', () => {
    const result = resolveFakerMethod('finance', 'accountName');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves finance.accountNumber', () => {
    const result = resolveFakerMethod('finance', 'accountNumber');
    expect(result).not.toBeNull();
  });

  it('resolves finance.routingNumber', () => {
    const result = resolveFakerMethod('finance', 'routingNumber');
    expect(result).not.toBeNull();
  });

  it('resolves finance.amount', () => {
    const result = resolveFakerMethod('finance', 'amount');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves finance.currencyName', () => {
    const result = resolveFakerMethod('finance', 'currencyName');
    expect(result).not.toBeNull();
  });

  it('resolves finance.bitcoinAddress', () => {
    const result = resolveFakerMethod('finance', 'bitcoinAddress');
    expect(result).not.toBeNull();
  });

  it('resolves finance.ethereumAddress', () => {
    const result = resolveFakerMethod('finance', 'ethereumAddress');
    expect(result).not.toBeNull();
  });

  it('resolves finance.iban', () => {
    const result = resolveFakerMethod('finance', 'iban');
    expect(result).not.toBeNull();
  });

  it('resolves finance.bic', () => {
    const result = resolveFakerMethod('finance', 'bic');
    expect(result).not.toBeNull();
  });

  it('returns null for unknown finance method', () => {
    expect(resolveFakerMethod('finance', 'nonexistent')).toBeNull();
  });
});

describe('resolveFakerMethod — date category (lines 504-514)', () => {
  it('resolves date.future', () => {
    const result = resolveFakerMethod('date', 'future');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(value).toBeInstanceOf(Date);
  });

  it('resolves date.between', () => {
    const result = resolveFakerMethod('date', 'between');
    expect(result).not.toBeNull();
  });

  it('resolves date.recent', () => {
    const result = resolveFakerMethod('date', 'recent');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(value).toBeInstanceOf(Date);
  });

  it('resolves date.soon', () => {
    const result = resolveFakerMethod('date', 'soon');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(value).toBeInstanceOf(Date);
  });

  it('resolves date.month', () => {
    const result = resolveFakerMethod('date', 'month');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves date.weekday', () => {
    const result = resolveFakerMethod('date', 'weekday');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('returns null for unknown date method', () => {
    expect(resolveFakerMethod('date', 'nonexistent')).toBeNull();
  });
});

describe('resolveFakerMethod — lorem category (lines 516-527)', () => {
  it('resolves lorem.words', () => {
    const result = resolveFakerMethod('lorem', 'words');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves lorem.sentences', () => {
    const result = resolveFakerMethod('lorem', 'sentences');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves lorem.paragraphs', () => {
    const result = resolveFakerMethod('lorem', 'paragraphs');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('resolves lorem.slug', () => {
    const result = resolveFakerMethod('lorem', 'slug');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });

  it('returns null for unknown lorem method', () => {
    expect(resolveFakerMethod('lorem', 'nonexistent')).toBeNull();
  });
});

describe('resolveFakerMethod — default branch in mapMethod (line 528-530)', () => {
  it('returns null for known mapped category with unmapped method (hits default)', () => {
    // 'database' maps to itself; mapMethod default returns undefined for it
    const result = resolveFakerMethod('database', 'nonexistentMethod');
    expect(result).toBeNull();
  });
});

describe('resolveFakerMethod — location.zipCode special fallback (lines 543-548)', () => {
  it('resolves address.zipCode via location.postalCode fallback', () => {
    const result = resolveFakerMethod('address', 'zipCode');
    expect(result).not.toBeNull();
    const value = result!.fn.call(result!.ctx);
    expect(typeof value).toBe('string');
  });
});

describe('unique fields derive their value from the document sequence', () => {
  const node = (over: Partial<FieldNode>): FieldNode => ({
    id: 'n1',
    name: 'username',
    type: 'string',
    enabled: true,
    nullProbability: 0,
    unique: true,
    valueConfig: { mode: 'literal', literalValue: 'ada' },
    ...over
  });

  it('suffixes a unique string with the sequence', () => {
    expect(generateFieldNodeValue(node({}), 0)).toBe('ada-0');
    expect(generateFieldNodeValue(node({}), 41)).toBe('ada-41');
  });

  it('never repeats a value across a run, which a random draw does', () => {
    // A random draw collides: `faker.lorem.word()` over 200 documents hit
    // `gaming.players.username_1` and Mongo refused the batch.
    const field = node({
      valueConfig: { mode: 'faker', fakerCategory: 'lorem', fakerMethod: 'word' }
    });
    const values = new Set<string>();
    for (let seq = 0; seq < 200; seq++) values.add(generateFieldNodeValue(field, seq));
    expect(values.size).toBe(200);
  });

  it('counts a unique number up from the range floor rather than adding to the draw', () => {
    const field = node({
      name: 'seat',
      type: 'number',
      valueConfig: { mode: 'range', numberRange: { min: 50, max: 60, decimals: 0 } }
    });
    expect(generateFieldNodeValue(field, 0)).toBe(50);
    expect(generateFieldNodeValue(field, 7)).toBe(57);
    const values = new Set<number>();
    for (let seq = 0; seq < 100; seq++) values.add(generateFieldNodeValue(field, seq));
    expect(values.size).toBe(100);
  });

  it('steps a unique date by a millisecond per document', () => {
    const field = node({
      name: 'slot',
      type: 'date',
      valueConfig: { mode: 'literal', literalValue: '2026-08-21T00:00:00.000Z' }
    });
    const first = generateFieldNodeValue(field, 0) as Date;
    const later = generateFieldNodeValue(field, 5) as Date;
    expect(later.getTime() - first.getTime()).toBe(5);
  });

  it('leaves an ObjectId alone — it is already unique', () => {
    const field = node({ name: 'ref', type: 'objectId', valueConfig: undefined });
    const value = generateFieldNodeValue(field, 3);
    expect(value).toBeInstanceOf(ObjectId);
  });

  it('carries the sequence into nested children and array elements', () => {
    const config: DocumentGenerationConfig = {
      fields: [
        {
          id: 'p',
          name: 'profile',
          type: 'object',
          enabled: true,
          nullProbability: 0,
          children: [node({ id: 'e', name: 'email' })]
        },
        {
          id: 'a',
          name: 'handles',
          type: 'array',
          enabled: true,
          nullProbability: 0,
          arrayConfig: {
            minLength: 1,
            maxLength: 1,
            elementType: 'object',
            elementChildren: [node({ id: 'h', name: 'handle' })]
          }
        }
      ]
    };

    const doc = generateDocumentFromTree(config, 9);
    expect(doc['profile'].email).toBe('ada-9');
    expect(doc['handles'][0].handle).toBe('ada-9');
  });

  it('generates numbers for an array whose element type is number', () => {
    const values = generateArrayFromConfig({
      minLength: 2,
      maxLength: 2,
      elementType: 'number',
      elementValueConfig: { mode: 'range', numberRange: { min: -90, max: 90, decimals: 6 } }
    });
    expect(values).toHaveLength(2);
    for (const value of values) {
      expect(typeof value).toBe('number');
      expect(value).toBeGreaterThanOrEqual(-90);
      expect(value).toBeLessThanOrEqual(90);
    }
  });
});

describe('resolveFakerMethod: the methods Faker 10 removed', () => {
  // Every pair in the catalog (`fakerMappings.ts`) that Faker 10 has no function for. A saved
  // generation config can name them too.
  const REMOVED = [
    ['internet', 'color'],
    ['address', 'streetSuffix'],
    ['company', 'companySuffix'],
    ['commerce', 'color'],
    ['finance', 'account'],
    ['datatype', 'number'],
    ['datatype', 'float'],
    ['datatype', 'uuid'],
    ['datatype', 'hexaDecimal'],
    ['datatype', 'json'],
    ['random', 'alphaNumeric'],
    ['random', 'word'],
    ['random', 'words'],
    ['random', 'locale'],
    ['image', 'image'],
    ['image', 'imageUrl'],
    ['image', 'abstract'],
    ['image', 'animals'],
    ['image', 'business'],
    ['image', 'cats'],
    ['image', 'city'],
    ['image', 'food'],
    ['image', 'nature'],
    ['image', 'people'],
    ['image', 'sports'],
    ['image', 'transport'],
    ['git', 'shortSha']
  ] as const;

  it('answers every removed method with a value', () => {
    for (const [category, method] of REMOVED) {
      const resolved = resolveFakerMethod(category, method);
      expect(resolved, `${category}.${method}`).not.toBeNull();
      const value = resolved?.fn.call(resolved.ctx);
      expect(value === '' || value === undefined || value === null, `${category}.${method}`).toBe(
        false
      );
    }
  });

  it('fills a string field with a UUID and a number field with numbers', () => {
    const faker = (method: string): PrimitiveValueConfig => ({
      mode: 'faker',
      fakerCategory: 'datatype',
      fakerMethod: method
    });
    expect(generatePrimitiveValue('string', faker('uuid'))).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
    );
    const ints = Array.from({ length: 20 }, () =>
      generatePrimitiveValue('number', faker('number'))
    );
    expect(ints.every((n) => Number.isInteger(n) && n >= 0 && n <= 99_999)).toBe(true);
    expect(ints.some((n) => n !== 0)).toBe(true);
    const floats = Array.from({ length: 20 }, () =>
      generatePrimitiveValue('number', faker('float'))
    );
    expect(floats.every((n) => typeof n === 'number' && n <= 99_999)).toBe(true);
    expect(floats.some((n) => !Number.isInteger(n))).toBe(true);
    expect(generatePrimitiveValue('string', faker('json'))).toMatch(/^\{.*\}$/);
  });
});

describe('a saved street suffix', () => {
  it('draws a suffix word of the locale, not a whole street', async () => {
    const { faker } = await import('@faker-js/faker');
    const suffixes = new Set(faker.definitions.location.street_suffix);
    const resolved = resolveFakerMethod('address', 'streetSuffix');
    for (let i = 0; i < 30; i++) {
      const value = resolved?.fn.call(resolved.ctx) as string;
      expect(value.includes(' ')).toBe(false);
      expect(suffixes.has(value)).toBe(true);
    }
  });
});
