/**
 * The result profile: the sample, the field discovery, the value kinds, the date and number
 * tests, the roles and the result-level facts.
 */
import { describe, expect, it } from 'bun:test';
import type { ResultMarks } from '@shared/chart/chartExactness';
import { type FieldProfile, profileResult, type ResultProfile } from '@shared/chart/chartProfile';
import {
  nameWords,
  PROFILE_LIMITS,
  parseIsoDate,
  sampleIndices
} from '@shared/chart/chartProfileScan';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

/** The profile of one field. */
function field(profile: ResultProfile, path: string): FieldProfile {
  const found = profile.fields.find((f) => f.path === path);
  if (!found) throw new Error(`no field ${path}`);
  return found;
}

/** The profile of `values` as one field `name`, one row each. */
const one = (name: string, values: unknown[]) =>
  field(profileResult(values.map((value) => ({ [name]: value }))), name);

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

describe('the sample', () => {
  it('reads every row of a result of up to 5,000 rows', () => {
    const profile = profileResult(range(5000).map((i) => ({ i })));
    expect(profile).toMatchObject({ rowCount: 5000, sampleSize: 5000, sampled: false });
  });

  it('reads the first 2,000 rows, then an even stride over the rest to 5,000', () => {
    const indices = sampleIndices(32_000);
    expect(indices).toHaveLength(PROFILE_LIMITS.sampleRows);
    expect(indices.slice(0, 2000)).toEqual(range(2000));
    expect(indices.slice(2000, 2003)).toEqual([2000, 2010, 2020]);
    expect(indices.at(-1)).toBe(31_990);
    expect(indices.every((value, i) => i === 0 || value > (indices[i - 1] as number))).toBe(true);
  });

  it('marks a larger result as sampled', () => {
    const profile = profileResult(range(12_000).map((i) => ({ i })));
    expect(profile).toMatchObject({ rowCount: 12_000, sampleSize: 5000, sampled: true });
  });
});

describe('field discovery', () => {
  it('finds a field that shows first after row 50', () => {
    const rows: Record<string, unknown>[] = range(80).map((i) => ({ a: i }));
    rows[60] = { a: 60, late: 'x' };
    expect(profileResult(rows).fields.map((f) => f.path)).toEqual(['a', 'late']);
  });

  it('keeps the column order of first appearance', () => {
    const profile = profileResult([
      { b: 1, a: 2 },
      { c: 3, a: 4 }
    ]);
    expect(profile.fields.map((f) => [f.path, f.order])).toEqual([
      ['b', 0],
      ['a', 1],
      ['c', 2]
    ]);
  });

  it('records nested objects as dotted paths and a parent that holds a scalar too', () => {
    const profile = profileResult([{ a: { b: 1, c: { d: 'x' } } }, { a: 5 }]);
    expect(profile.fields.map((f) => f.path)).toEqual(['a.b', 'a.c.d', 'a']);
    expect(field(profile, 'a').shares).toMatchObject({ number: 0.5, object: 0.5 });
  });

  it('records at most 200 paths', () => {
    const row = Object.fromEntries(range(250).map((i) => [`f${i}`, i]));
    const profile = profileResult([row]);
    expect(profile.fields).toHaveLength(200);
    expect(profile.pathsCapped).toBe(true);
  });

  it('stops at a depth of 6 segments and records the deeper object as one object value', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } };
    const profile = profileResult([deep]);
    expect(profile.fields.map((f) => f.path)).toEqual(['a.b.c.d.e.f']);
    expect(profile.fields[0]?.type).toBe('object');
  });

  it('records an array as an array and does not go into it', () => {
    const profile = profileResult([{ tags: [{ x: 1 }], n: 1 }]);
    expect(profile.fields.map((f) => f.path)).toEqual(['tags', 'n']);
    expect(field(profile, 'tags')).toMatchObject({ type: 'array', role: 'array' });
  });

  it('skips a key the chart cannot address and a __type record', () => {
    const row = JSON.parse('{"a.b": 1, "": 2, "__proto__": 3, "t": {"__type": "x", "v": 1}}');
    const profile = profileResult([row]);
    expect(profile.fields.map((f) => f.path)).toEqual(['t']);
    expect(field(profile, 't').type).toBe('object');
  });

  it('adds no field for a row that is not a plain object, but counts the row', () => {
    const profile = profileResult([{ a: 1 }, 'text', null, [1]]);
    expect(profile.fields.map((f) => f.path)).toEqual(['a']);
    expect(field(profile, 'a').nullShare).toBe(0.75);
  });
});

describe('value kinds', () => {
  it('reads each Extended JSON wrapper as its value kind', () => {
    const profile = profileResult([
      {
        at: { $date: '2026-01-02T03:04:05Z' },
        atLong: { $date: { $numberLong: String(START) } },
        long: { $numberLong: '12' },
        decimal: { $numberDecimal: '3.50' },
        int: { $numberInt: '4' },
        oid: { $oid: '65a1b2c3d4e5f60718293a4b' },
        uuid: { $binary: { base64: 'AAAA', subType: '04' } },
        ts: { $timestamp: { t: 1, i: 1 } },
        nan: { $numberDouble: 'NaN' },
        gone: { $undefined: true }
      }
    ]);
    const kind = (path: string) => field(profile, path).type;
    expect(kind('at')).toBe('date');
    expect(field(profile, 'atLong').dates?.min).toBe(START);
    expect(kind('long')).toBe('number');
    expect(kind('decimal')).toBe('number');
    expect(kind('int')).toBe('number');
    expect(kind('oid')).toBe('string');
    expect(field(profile, 'oid').role).toBe('id');
    expect(field(profile, 'uuid')).toMatchObject({ type: 'object', role: 'id' });
    expect(kind('ts')).toBe('object');
    expect(field(profile, 'nan').nullShare).toBe(1);
    expect(field(profile, 'gone').type).toBe('empty');
  });

  it('reads a Date object as a date', () => {
    expect(one('when', [new Date(START), new Date(START + DAY)]).dates).toEqual({
      min: START,
      max: START + DAY,
      minuteAligned: true
    });
  });

  it('counts null and missing values as the null share, and the shares sum to 1', () => {
    const profile = profileResult([{ a: 1 }, { a: null }, { b: 'x' }, { a: 'text' }]);
    const a = field(profile, 'a');
    expect(a.nullShare).toBe(0.5);
    expect(a.shares).toMatchObject({ number: 0.25, string: 0.25, null: 0.5 });
    expect(Object.values(a.shares).reduce((sum, share) => sum + share, 0)).toBeCloseTo(1);
  });

  it('flags a field with two kind groups as mixed, and not one with 98% of one kind', () => {
    expect(one('m', [1, 2, 3, 'a', 'b']).mixed).toBe(true);
    expect(one('m', [...range(99), 'a']).mixed).toBe(false);
  });
});

describe('field facts', () => {
  it('counts distinct labels as the chart shows them', () => {
    const f = one('v', [1, '1', 2, { $numberLong: '2' }, 'x']);
    expect(f.distinctCount).toBe(3);
    expect(f.distinctShare).toBeCloseTo(3 / 5);
  });

  it('records the number range, the sign, wholeness and magnitude', () => {
    expect(one('n', [-2, 4, 10]).numbers).toEqual({
      min: -2,
      max: 10,
      hasNegative: true,
      whole: true,
      meanAbs: 16 / 3
    });
    expect(one('n', [1.5, 2]).numbers?.whole).toBe(false);
  });

  it('records the date range and whether every date sits on a whole minute', () => {
    const aligned = one('d', ['2026-01-01T10:00:00Z', '2026-01-03T11:30:00Z']);
    expect(aligned.dates).toEqual({
      min: Date.UTC(2026, 0, 1, 10),
      max: Date.UTC(2026, 0, 3, 11, 30),
      minuteAligned: true
    });
    expect(one('d', ['2026-01-01T10:00:07Z', '2026-01-02']).dates?.minuteAligned).toBe(false);
  });

  it('records the 90th-percentile label length', () => {
    const labels = [...range(9).map(() => 'abc'), 'x'.repeat(50)];
    expect(one('s', labels).labelLengthP90).toBe(3);
    expect(one('s', [...labels, 'y'.repeat(50)]).labelLengthP90).toBe(50);
    expect(one('s', ['z'.repeat(300)]).labelLengthP90).toBe(255);
  });

  it('records the monotonic share of the ordered values', () => {
    expect(one('n', [1, 2, 3, 4]).monotonicShare).toBe(1);
    expect(one('n', [4, 3, 3, 1]).monotonicShare).toBe(1);
    expect(one('n', [1, 3, 2, 4, 3]).monotonicShare).toBe(0.5);
    expect(one('s', ['a']).monotonicShare).toBe(0);
  });

  it('marks a dense, strictly increasing run of 20 or more whole numbers as a sequence', () => {
    expect(one('n', range(20)).sequence).toBe(true);
    expect(one('n', range(19)).sequence).toBe(false);
    expect(
      one(
        'n',
        range(20).map((i) => i * 10)
      ).sequence
    ).toBe(false);
    expect(one('n', range(20).reverse()).sequence).toBe(false);
    expect(
      one(
        'n',
        range(20).map((i) => Math.floor(i / 2))
      ).sequence
    ).toBe(false);
  });
});

describe('inexact values', () => {
  it('marks a Decimal128 and a Long beyond 2^53, as chartExactness does', () => {
    const profile = profileResult([
      { d: { $numberDecimal: '1.10' }, big: { $numberLong: '9007199254740993' }, ok: 1 }
    ]);
    expect(field(profile, 'd').inexact).toBe(true);
    expect(field(profile, 'big').inexact).toBe(true);
    expect(field(profile, 'ok').inexact).toBe(false);
  });

  it('marks a numeric text that a double cannot hold, as the chart reads it as numbers', () => {
    const profile = profileResult([
      { big: '9007199254740993', long: '0.12345678901234567', ok: '12.50' },
      { big: '1', long: '2', ok: '3' }
    ]);
    expect(field(profile, 'big')).toMatchObject({ type: 'number', inexact: true });
    expect(field(profile, 'long')).toMatchObject({ type: 'number', inexact: true });
    expect(field(profile, 'ok')).toMatchObject({ type: 'number', inexact: false });
  });

  it('reads the marks by the row index in the result, also for a sampled result', () => {
    const rows = range(12_000).map((i) => ({ n: i }));
    const seen: number[] = [];
    const marks: ResultMarks = {
      markOf: (_doc, index) => {
        seen.push(index);
        return index === 11_990
          ? { path: [index, 'n'], type: 'long', value: '9007199254740993' }
          : undefined;
      }
    };
    const profile = profileResult(rows, { marks });
    expect(field(profile, 'n').inexact).toBe(true);
    expect(seen).toContain(11_990);
    expect(seen.every((index) => sampleIndices(12_000).includes(index))).toBe(true);
  });
});

describe('dates', () => {
  it('parses the ISO forms with a zone offset, a space separator and a fraction', () => {
    const at = Date.UTC(2026, 4, 6, 7, 8, 9);
    expect(parseIsoDate('2026-05-06T07:08:09Z')).toBe(at);
    expect(parseIsoDate('2026-05-06 07:08:09Z')).toBe(at);
    expect(parseIsoDate('2026-05-06T09:08:09+02')).toBe(at);
    expect(parseIsoDate('2026-05-06T12:38:09+0530')).toBe(at);
    expect(parseIsoDate('2026-05-06T02:08:09-05:00')).toBe(at);
    expect(parseIsoDate('2026-05-06T07:08:09.123456Z')).toBe(at + 123);
    expect(parseIsoDate('2026-05-06T07:08')).toBe(Date.UTC(2026, 4, 6, 7, 8));
    expect(parseIsoDate('2026-05-06')).toBe(Date.UTC(2026, 4, 6));
  });

  it('refuses a date that does not exist and text that is not ISO', () => {
    expect(parseIsoDate('2026-02-30')).toBeUndefined();
    expect(parseIsoDate('2026-13-01')).toBeUndefined();
    expect(parseIsoDate('2026-01-01T24:00')).toBeUndefined();
    expect(parseIsoDate('01/02/2026')).toBeUndefined();
    expect(parseIsoDate('2026-01-01 and more')).toBeUndefined();
  });

  it('reads ISO text as a time field', () => {
    expect(one('when', ['2026-01-01T00:00:00Z', '2026-01-02 10:00:00+02:00'])).toMatchObject({
      type: 'date',
      role: 'time'
    });
  });

  it('reads epoch milliseconds as dates when the values are in range and the name is a time', () => {
    const values = range(50).map((i) => 1.7e12 + i * DAY);
    const f = one('signupAt', values);
    expect(f).toMatchObject({ type: 'date', role: 'time', epochUnit: 'milliseconds' });
    expect(f.dates).toMatchObject({ min: 1.7e12, max: 1.7e12 + 49 * DAY });
    expect(f.numbers).toBeUndefined();
  });

  it('reads epoch seconds as dates, in milliseconds', () => {
    const f = one('event_ts', [1.7e9, 1.7e9 + 3600, 1.7e9 + 7200]);
    expect(f).toMatchObject({ role: 'time', epochUnit: 'seconds' });
    expect(f.dates?.min).toBe(1.7e12);
  });

  it('never makes a date from the name or the range alone', () => {
    expect(one('createdAt', [1.5, 2.5, 3.5, 4.5]).role).toBe('measure');
    expect(one('amount', [1.7e12, 1.8e12, 1.9e12]).epochUnit).toBeUndefined();
  });

  it('needs 98% of the values in one epoch range', () => {
    const values = [...range(97).map((i) => 1.7e12 + i), 1, 2, 3];
    expect(one('updatedAt', values).epochUnit).toBeUndefined();
    expect(one('updatedAt', [...range(98).map((i) => 1.7e12 + i), 1, 2]).epochUnit).toBe(
      'milliseconds'
    );
  });

  it('reads the time words of a name', () => {
    expect(nameWords('order.p95LatencyMs')).toEqual(['p95', 'latency', 'ms']);
    expect(nameWords('userID')).toEqual(['user', 'id']);
    expect(nameWords('_id')).toEqual(['id']);
    expect(nameWords('created_at')).toEqual(['created', 'at']);
  });
});

describe('numeric text', () => {
  it('reads text as numbers when 98% of the values are canonical numbers', () => {
    const f = one('price', ['1.50', '20', '-3', '4e2']);
    expect(f).toMatchObject({ type: 'number', role: 'measure' });
    expect(f.shares.numericText).toBe(1);
    expect(f.numbers).toMatchObject({ min: -3, max: 400 });
  });

  it('keeps a code with leading zeros as text', () => {
    const zips = ['02134', '10001', '94105', '60601'];
    expect(one('zip', zips)).toMatchObject({ type: 'string', role: 'dimension' });
  });

  it('keeps text when fewer than 98% of the values are numbers', () => {
    const f = one('code', [...range(97).map(String), 'a', 'b', 'c']);
    expect(f.shares.numericText).toBe(0);
    expect(f.type).toBe('string');
  });
});

describe('declared column types', () => {
  it('takes a declared type as given and does not sniff', () => {
    const rows = [
      {
        iso: '2026-01-01T00:00:00Z',
        digits: '12',
        day: '2026-01-02',
        flag: 't',
        n: { $numberDecimal: '1.5' }
      },
      { iso: '2026-01-02T00:00:00Z', digits: '13', day: '2026-01-03', flag: 'f', n: 2 }
    ];
    const profile = profileResult(rows, {
      columnTypes: { iso: 'string', digits: 'number', day: 'date', flag: 'boolean', n: 'number' }
    });
    expect(field(profile, 'iso')).toMatchObject({ type: 'string', declared: 'string' });
    expect(field(profile, 'digits')).toMatchObject({ type: 'number', declared: 'number' });
    expect(field(profile, 'digits').numbers).toMatchObject({ min: 12, max: 13 });
    expect(field(profile, 'day').dates?.min).toBe(Date.UTC(2026, 0, 2));
    expect(field(profile, 'flag').type).toBe('boolean');
    expect(field(profile, 'n')).toMatchObject({ type: 'number', inexact: true });
  });

  it('reads no epoch date from a declared number', () => {
    const f = field(
      profileResult([{ createdAt: 1.7e12 }, { createdAt: 1.8e12 }], {
        columnTypes: { createdAt: 'number' }
      }),
      'createdAt'
    );
    expect(f.epochUnit).toBeUndefined();
  });
});

describe('roles', () => {
  const objectId = (i: number) => (0xabc000 + i).toString(16).padStart(24, '0');

  it('reads an ID name with unique values as an identifier', () => {
    expect(one('_id', ['a', 'b', 'c']).role).toBe('id');
    expect(one('userId', [1, 2, 3]).role).toBe('id');
  });

  it('reads an ID name with repeated values as a dimension, never a measure', () => {
    expect(one('customerId', [1, 1, 2, 3, 3, 4]).role).toBe('dimension');
    expect(one('customer_id', ['a', 'a', 'b']).role).toBe('dimension');
  });

  it('reads ObjectId and UUID values as an identifier whatever the name', () => {
    expect(one('ref', [objectId(1), objectId(1), objectId(2)]).role).toBe('id');
    expect(one('key', ['123e4567-e89b-12d3-a456-426614174000']).role).toBe('id');
  });

  it('reads a sequence with unique values as an identifier', () => {
    expect(one('n', range(30)).role).toBe('id');
    expect(one('n', range(19)).role).toBe('measure');
  });

  it('reads a time before a measure', () => {
    expect(one('day', ['2026-01-01', '2026-01-02', '2026-01-03']).role).toBe('time');
  });

  it('needs more than 2 distinct values for a measure, or a name that names one', () => {
    expect(one('amount', [1, 2, 3]).role).toBe('measure');
    expect(one('flag', [0, 1, 0, 1]).role).toBe('dimension');
    expect(one('weight', [0.5, 0.25, 0.5]).role).toBe('other');
    expect(one('ratio', [0.5, 0.25, 0.5]).role).toBe('measure');
    expect(one('amount', [10, 20, 10, 20]).role).toBe('measure');
  });

  it('reads whole numbers with at most 12 values as a dimension', () => {
    expect(one('year', [2019, 2020, 2021, 2022, 2023, 2024, 2025, 2026]).role).toBe('dimension');
    expect(one('statusCode', [200, 404, 500, 200]).role).toBe('dimension');
    expect(one('priority', [1, 2, 3, 2, 1]).role).toBe('dimension');
  });

  it('reads whole numbers with at most 12 values as a measure when the name names one', () => {
    expect(one('rating', [1, 2, 3, 4, 5, 1, 2])).toMatchObject({
      role: 'measure',
      measureKind: 'rate'
    });
    expect(one('quantity', [1, 2, 3, 4, 5, 6, 7, 8, 9])).toMatchObject({
      role: 'measure',
      measureKind: 'amount'
    });
    expect(one('value', [6, 41, 87, 940])).toMatchObject({
      role: 'measure',
      measureKind: 'amount'
    });
  });

  it('reads whole numbers with more than 12 values, or fractions, as a measure whatever the name', () => {
    expect(
      one(
        'reading',
        range(13).map((i) => i * 7)
      ).role
    ).toBe('measure');
    expect(one('reading', [1.5, 2.5, 3.5]).role).toBe('measure');
  });

  it('reads short text and booleans as a dimension', () => {
    expect(one('status', ['paid', 'sent', 'paid']).role).toBe('dimension');
    expect(one('active', [true, false, true]).role).toBe('dimension');
  });

  it('reads long, mostly unique text as free text', () => {
    const notes = range(10).map((i) => `${'a long sentence about the order '.repeat(2)}${i}`);
    expect(one('note', notes).role).toBe('freeText');
    expect(one('note', [...notes.slice(0, 2), ...notes.slice(0, 2), notes[0]]).role).toBe(
      'dimension'
    );
  });

  it('reads arrays as an array and a mix as other', () => {
    expect(one('tags', [['a'], ['b']]).role).toBe('array');
    expect(one('mix', [1, 'a', true, { x: 1 }]).role).toBe('other');
  });

  it('gives a measure a rate kind only when its name says so', () => {
    for (const name of [
      'errorRate',
      'cpuPct',
      'avgPrice',
      'durationMs',
      'p95_latency',
      'temperature',
      'score'
    ]) {
      expect(one(name, [1, 2, 3]).measureKind).toBe('rate');
    }
    for (const name of ['total', 'attempts', 'generated', 'meaning']) {
      expect(one(name, [1.5, 2.5, 3.5]).measureKind).toBe('amount');
    }
  });

  it('marks a measure whose name says what it is', () => {
    expect(one('total', [1, 2, 3]).measureNamed).toBe(true);
    expect(one('cpuPct', [1, 2, 3]).measureNamed).toBe(true);
    expect(one('reading', [1, 2, 3]).measureNamed).toBe(false);
  });
});

describe('pre-aggregated results', () => {
  it('reads a $group output with a unique _id as pre-aggregated, and its _id as a dimension', () => {
    const profile = profileResult([
      { _id: 'a', count: 10 },
      { _id: 'b', count: 5 },
      { _id: 'c', count: 2 }
    ]);
    expect(profile).toMatchObject({ preAggregated: true, groupKey: ['_id'] });
    expect(field(profile, '_id')).toMatchObject({ role: 'dimension', idLike: false });
  });

  it('takes every _id path together as the key of a compound $group', () => {
    const rows = [2024, 2025].flatMap((year) =>
      [1, 2, 3].map((month) => ({ _id: { year, month }, total: year + month * 7 }))
    );
    const profile = profileResult(rows);
    expect(profile.groupKey).toEqual(['_id.year', '_id.month']);
    expect(field(profile, '_id.month')).toMatchObject({ role: 'dimension' });
    expect(field(profile, '_id.month').measureKind).toBeUndefined();
  });

  it('reads a numeric _id key as a dimension and a date _id key as a time', () => {
    const years = profileResult([
      { _id: 2024, total: 1 },
      { _id: 2025, total: 2 },
      { _id: 2026, total: 3 }
    ]);
    expect(field(years, '_id').role).toBe('dimension');
    const days = profileResult([
      { _id: { $date: '2026-01-01T00:00:00Z' }, total: 1 },
      { _id: { $date: '2026-01-02T00:00:00Z' }, total: 2 },
      { _id: { $date: '2026-01-03T00:00:00Z' }, total: 4 }
    ]);
    expect(field(days, '_id').role).toBe('time');
  });

  it('finds a unique pair of dimensions, as a GROUP BY of two columns', () => {
    const rows = ['n', 's'].flatMap((region) =>
      ['x', 'y', 'z'].map((product, i) => ({ region, product, revenue: 10 * i + region.length }))
    );
    expect(profileResult(rows).groupKey).toEqual(['region', 'product']);
  });

  it('takes a minute-aligned time field as a key, and not an unaligned one', () => {
    const hourly = range(24).map((i) => ({
      ts: new Date(START + i * 3_600_000).toISOString(),
      requests: 100 + ((i * 37) % 50)
    }));
    expect(profileResult(hourly).groupKey).toEqual(['ts']);
    const events = hourly.map((row, i) => ({
      ...row,
      ts: new Date(START + i * 3_600_000 + 1234).toISOString()
    }));
    expect(profileResult(events).preAggregated).toBe(false);
  });

  it('is never pre-aggregated with an identifier outside the key', () => {
    const rows = ['a', 'b', 'c'].map((status, i) => ({
      _id: { $oid: (0xabc + i).toString(16).padStart(24, '0') },
      status,
      total: i + 1
    }));
    expect(profileResult(rows).preAggregated).toBe(false);
  });

  it('is never pre-aggregated without a measure, with a repeated key, or past 1,000 rows', () => {
    expect(
      profileResult([
        { _id: 'a', label: 'x' },
        { _id: 'b', label: 'y' }
      ]).preAggregated
    ).toBe(false);
    expect(
      profileResult([
        { status: 'a', total: 1 },
        { status: 'a', total: 2 },
        { status: 'b', total: 3 }
      ]).preAggregated
    ).toBe(false);
    const many = range(1001).map((i) => ({ _id: `k${i}`, total: i * 3 }));
    expect(profileResult(many).preAggregated).toBe(false);
    expect(profileResult(many.slice(0, 1000)).preAggregated).toBe(true);
  });

  it('reads every number beside the key of a grouped result as a measure', () => {
    const statuses = ['new', 'open', 'held', 'sent', 'paid', 'lost', 'done'];
    const rows = statuses.map((status, i) => ({
      status,
      n: i + 1,
      errorRate: i % 2,
      total: 100 + i * 37.5
    }));
    const profile = profileResult(rows);
    expect(profile).toMatchObject({ preAggregated: true, groupKey: ['status'] });
    expect(field(profile, 'n')).toMatchObject({ role: 'measure', measureKind: 'amount' });
    expect(field(profile, 'errorRate')).toMatchObject({ role: 'measure', measureKind: 'rate' });
  });

  it('reads a key beside numbers only as grouped, even when no number is a measure alone', () => {
    // GROUP BY status with COUNT(*) AS n: `n` holds 7 whole values and no measure name, so it is
    // no measure by itself. Every field beside the unique key is a number, which is the shape of
    // a $group or GROUP BY output, so the key search counts those numbers as its measure.
    const rows = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((status, i) => ({ status, n: i + 1 }));
    const profile = profileResult(rows);
    expect(profile).toMatchObject({ preAggregated: true, groupKey: ['status'] });
    expect(field(profile, 'n').role).toBe('measure');
  });

  it('reads raw documents with a unique text _id as rows, not as a grouped result', () => {
    // Forty orders with a string `_id`, text, a boolean and a date beside numbers. A unique `_id`
    // alone does not make a $group output: the fields beside a key must all be aggregates.
    const day = 86_400_000;
    const orders = range(40).map((i) => ({
      _id: `o${i}`,
      region: ['eu', 'us', 'apac'][i % 3],
      status: i % 4 === 0 ? 'open' : 'closed',
      revenue: (i + 1) * 10,
      units: (i % 5) + 1,
      flagged: i % 2 === 0,
      createdAt: { $date: new Date(START + i * 3 * day).toISOString() }
    }));
    expect(profileResult(orders)).toMatchObject({ preAggregated: false, groupKey: [] });
    // A unique date with text beside it is raw rows too.
    const byDay = orders.map(({ _id: _drop, ...row }) => row);
    expect(profileResult(byDay).preAggregated).toBe(false);
    // One row per day with numbers only beside the day IS a grouped shape, and may stay so.
    const bucketed = range(30).map((i) => ({
      day: { $date: new Date(START + i * day).toISOString() },
      orders: 100 + ((i * 37) % 90),
      revenue: 1000 + i * 7
    }));
    expect(profileResult(bucketed)).toMatchObject({ preAggregated: true, groupKey: ['day'] });
  });

  it('keeps few whole numbers of raw rows as a dimension', () => {
    const withId = range(30).map((i) => ({
      _id: { $oid: (0xabc000 + i).toString(16).padStart(24, '0') },
      title: `task ${i}`,
      priority: 1 + (i % 5)
    }));
    const raw = profileResult(withId);
    expect(raw.preAggregated).toBe(false);
    expect(field(raw, 'priority').role).toBe('dimension');
    // A unique title is a key candidate, but `status` beside it is text and no field is a
    // measure, so the rows are not grouped and `priority` stays a dimension.
    const noId = profileResult(
      withId.map(({ _id: _drop, ...row }, i) => ({ ...row, status: `s${i % 3}` }))
    );
    expect(noId.preAggregated).toBe(false);
    expect(field(noId, 'priority').role).toBe('dimension');
  });
});

describe('result facts', () => {
  it('reads long form: a time, a dimension with 2 to 8 values and a measure', () => {
    const rows = range(40).map((i) => ({
      ts: new Date(START + i * 60_000 + 7).toISOString(),
      host: ['a', 'b', 'c'][i % 3],
      cpu: (i * 13) % 17
    }));
    expect(profileResult(rows).longForm).toBe(true);
    expect(profileResult(rows.map(({ cpu: _cpu, ...rest }) => rest)).longForm).toBe(false);
  });

  it('correlates pairs of measures over the rows that hold both', () => {
    // Fractions, so no whole-number field with 12 or fewer values reads as a dimension.
    const rows = range(10).map((i) => ({
      a: i + 0.5,
      b: 2 * i + 1.5,
      c: 9.5 - i,
      d: i === 3 ? null : ((i * 7) % 5) + 0.5
    }));
    const { correlations } = profileResult(rows);
    const pair = (x: string, y: string) => correlations.find((c) => c.x === x && c.y === y);
    expect(pair('a', 'b')?.r).toBeCloseTo(1);
    expect(pair('a', 'c')?.r).toBeCloseTo(-1);
    expect(pair('a', 'd')?.n).toBe(9);
  });

  it('gives no correlation for a pair with no spread or under 3 rows', () => {
    const flat = profileResult(
      range(5).map((i) => ({ a: i + 0.5, b: ([1, 2, 3, 1, 2][i] as number) + 0.5, k: 7.5 }))
    );
    expect(flat.correlations.map((c) => `${c.x}-${c.y}`)).toEqual(['a-b']);
    expect(
      profileResult([
        { a: 1, b: 2 },
        { a: 2, b: 3 }
      ]).correlations
    ).toEqual([]);
  });

  it('gives the same profile for the same rows', () => {
    const rows = range(300).map((i) => ({
      x: i % 7,
      y: `s${i % 5}`,
      t: new Date(START + i * DAY).toISOString()
    }));
    expect(profileResult(rows)).toEqual(profileResult(rows));
  });

  it('profiles an empty result', () => {
    expect(profileResult([])).toEqual({
      rowCount: 0,
      sampleSize: 0,
      sampled: false,
      pathsCapped: false,
      fields: [],
      preAggregated: false,
      groupKey: [],
      longForm: false,
      correlations: []
    });
  });
});
