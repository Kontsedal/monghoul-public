import {
  chartFieldKinds,
  chartFieldList,
  declareChartColumnTypes,
  declaredChartColumnTypes,
  fieldMetadataOf
} from '@renderer/results/views/chartView/chartFields';
import { type FieldProfile, profileResult } from '@shared/chart/chartProfile';
import { describe, expect, it } from 'vitest';

/**
 * The wizards' field list, read off the result profile (2.3.0 chart rework). The profile has its
 * own tests (`src/shared/chart/__tests__/chartProfile.unit.test.ts`); these hold the map to the `FieldMetadata`
 * the two wizards read, and the two faults the old field analysis had.
 */

const fieldsOf = (rows: unknown[]) => chartFieldList(profileResult(rows));
const byPath = (rows: unknown[]) => new Map(fieldsOf(rows).map((f) => [f.path, f]));

describe('chartFieldList', () => {
  it('maps each type, with the unique count, the number range and the date range', () => {
    const fields = byPath([
      { name: 'Alice', age: 30, joined: '2024-01-01T00:00:00Z', active: true },
      { name: 'Bob', age: 25, joined: '2024-06-01T00:00:00Z', active: false }
    ]);
    expect(fields.get('name')).toEqual({
      path: 'name',
      type: 'categorical',
      stats: { nullCount: 0, uniqueCount: 2 }
    });
    expect(fields.get('age')).toEqual({
      path: 'age',
      type: 'numeric',
      stats: { nullCount: 0, uniqueCount: 2, min: 25, max: 30 }
    });
    expect(fields.get('joined')).toEqual({
      path: 'joined',
      type: 'date',
      stats: {
        nullCount: 0,
        uniqueCount: 2,
        dateRange: [new Date('2024-01-01T00:00:00Z'), new Date('2024-06-01T00:00:00Z')]
      }
    });
    expect(fields.get('active')?.type).toBe('boolean');
  });

  it("keeps the result's column order, not the alphabetical one", () => {
    expect(fieldsOf([{ zone: 'a', amount: 1, b: true }]).map((f) => f.path)).toEqual([
      'zone',
      'amount',
      'b'
    ]);
  });

  it('returns no field for no rows', () => {
    expect(fieldsOf([])).toEqual([]);
  });

  it('offers a field that first shows after row 50', () => {
    // The old analysis read the paths of the first 50 documents only.
    const rows = Array.from({ length: 80 }, (_, i) => (i < 60 ? { n: i } : { n: i, late: i }));
    expect(byPath(rows).get('late')).toMatchObject({
      type: 'numeric',
      stats: { nullCount: 60, uniqueCount: 20, min: 60, max: 79 }
    });
  });

  it('never makes a date of a name ending in "at", such as `format`', () => {
    // The old analysis tried `new Date('12')` for a name that ends in "at", and the engine reads
    // that as 1 December 2001.
    expect(byPath([{ format: '12' }, { format: '14' }]).get('format')?.type).not.toBe('date');
    expect(byPath([{ format: 'csv' }, { format: 'json' }]).get('format')?.type).toBe('categorical');
  });

  it('types the ISO date forms as dates, and other text as text', () => {
    const typeOf = (value: string) => fieldsOf([{ v: value }])[0]?.type;
    expect(typeOf('2026-08-01T10:00:00+02:00')).toBe('date');
    expect(typeOf('2026-08-01T10:00:00.123-05:30')).toBe('date');
    expect(typeOf('2026-08-01 10:00:00')).toBe('date');
    expect(typeOf('2026-08-01 10:00')).toBe('date');
    expect(typeOf('2026-08')).toBe('categorical');
    expect(typeOf('2026-08-01 later')).toBe('categorical');
  });

  it('types numeric text as numbers, with the kind that tells the chart to read it so', () => {
    const fields = byPath([
      { sku: '284.90', zip: '02134' },
      { sku: '15.10', zip: '10001' }
    ]);
    expect(fields.get('sku')).toEqual({
      path: 'sku',
      type: 'numeric',
      kind: { numericText: true },
      stats: { nullCount: 0, uniqueCount: 2, min: 15.1, max: 284.9 }
    });
    // A leading zero is not a canonical number, so a ZIP code stays text.
    expect(fields.get('zip')).toEqual({
      path: 'zip',
      type: 'categorical',
      stats: { nullCount: 0, uniqueCount: 2 }
    });
  });

  it('types epoch numbers under a time name as dates, with their unit', () => {
    const ms = Date.UTC(2026, 0, 1);
    const fields = byPath([{ signupAt: ms }, { signupAt: ms + 86_400_000 }]);
    expect(fields.get('signupAt')).toEqual({
      path: 'signupAt',
      type: 'date',
      kind: { epochUnit: 'milliseconds' },
      stats: {
        nullCount: 0,
        uniqueCount: 2,
        dateRange: [new Date(ms), new Date(ms + 86_400_000)]
      }
    });
  });

  it('reads wrapped Decimal128 and Long values as numbers', () => {
    const fields = byPath([
      { revenue: { $numberDecimal: '284.90' }, orders: { $numberLong: '12' } },
      { revenue: { $numberDecimal: '15.10' }, orders: { $numberLong: '3' } }
    ]);
    expect(fields.get('revenue')?.type).toBe('numeric');
    expect(fields.get('revenue')?.stats).toMatchObject({ min: 15.1, max: 284.9 });
    expect(fields.get('orders')?.type).toBe('numeric');
  });

  it('offers no object, no array and no field without a value', () => {
    const fields = byPath([
      { meta: { region: 'eu' }, tags: ['a'], none: null, inf: { $numberDouble: 'Infinity' } },
      { meta: null, tags: ['b'], none: null, inf: { $numberDouble: 'NaN' } }
    ]);
    expect([...fields.keys()]).toEqual(['meta.region']);
    expect(fields.get('meta.region')?.stats?.nullCount).toBe(1);
  });
});

describe('fieldMetadataOf', () => {
  const shares = {
    number: 0,
    numericText: 0,
    boolean: 0,
    date: 0,
    string: 0,
    object: 0,
    array: 0,
    null: 0
  };
  const mixed = (over: Partial<typeof shares>): FieldProfile =>
    ({
      path: 'f',
      type: 'mixed',
      shares: { ...shares, ...over },
      nullShare: 0,
      distinctCount: 4
    }) as FieldProfile;

  it('gives a mixed field the type of its largest group, a tie to the first group', () => {
    expect(fieldMetadataOf(mixed({ date: 0.75, string: 0.25 }), 4)?.type).toBe('date');
    expect(fieldMetadataOf(mixed({ date: 0.5, string: 0.5 }), 4)?.type).toBe('date');
    expect(fieldMetadataOf(mixed({ number: 0.3, numericText: 0.3, string: 0.4 }), 4)?.type).toBe(
      'numeric'
    );
    expect(fieldMetadataOf(mixed({ string: 0.4, object: 0.6 }), 4)).toBeUndefined();
  });

  it('counts the nulls over the sample', () => {
    const field = { ...mixed({ string: 0.75 }), type: 'string', nullShare: 0.25 } as FieldProfile;
    expect(fieldMetadataOf(field, 4)?.stats?.nullCount).toBe(1);
  });
});

describe('chartFieldKinds', () => {
  it('holds the fields with a kind, by path', () => {
    const kinds = chartFieldKinds([
      { path: 'at', type: 'date', kind: { epochUnit: 'seconds' } },
      { path: 'n', type: 'numeric' },
      { path: 'total', type: 'numeric', kind: { numericText: true } }
    ]);
    expect([...kinds]).toEqual([
      ['at', { epochUnit: 'seconds' }],
      ['total', { numericText: true }]
    ]);
  });
});

describe('declared column types', () => {
  it('go with the documents array, and only with it', () => {
    const docs = [{ n: '1' }];
    declareChartColumnTypes(docs, { n: 'string' });
    expect(declaredChartColumnTypes(docs)).toEqual({ n: 'string' });
    expect(declaredChartColumnTypes([...docs])).toBeUndefined();
  });
});
