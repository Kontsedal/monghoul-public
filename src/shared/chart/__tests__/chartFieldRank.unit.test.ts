/**
 * Field ranking for chart suggestions: the X, value and split scores of each field, and the
 * reason code that comes with each score.
 */
import { describe, expect, it } from 'bun:test';
import { rankFields } from '@shared/chart/chartFieldRank';
import type { ResultProfile } from '@shared/chart/chartProfile';
import { fp, prof } from '@tests/helpers/app/chartProfiles';

const scores = (profile: ResultProfile, slot: 'x' | 'value' | 'split') =>
  Object.fromEntries(rankFields(profile, slot).map((r) => [r.path, r.score]));

describe('rankFields: the X slot', () => {
  it('scores by role and cardinality', () => {
    const profile = prof([
      fp('t', 'time'),
      fp('d', 'dimension'),
      fp('b', 'dimension', { type: 'boolean', distinctCount: 2 }),
      fp('m', 'measure', { distinctCount: 100 }),
      fp('i', 'id', { distinctCount: 100 }),
      fp('o', 'other', { distinctCount: 1 })
    ]);
    expect(scores(profile, 'x')).toEqual({ t: 40, d: 50, b: 35, m: 10, i: -45, o: 0 });
    expect(rankFields(profile, 'x').map((r) => r.path)).toEqual(['d', 't', 'b', 'm', 'o', 'i']);
  });

  it('gives 2 to 50 categories +20, 51 to 200 +5, more than 200 −15, and a time none', () => {
    const profile = prof([
      fp('a', 'dimension', { distinctCount: 50 }),
      fp('b', 'dimension', { distinctCount: 51 }),
      fp('c', 'dimension', { distinctCount: 200 }),
      fp('d', 'dimension', { distinctCount: 201 }),
      fp('e', 'dimension', { distinctCount: 1 }),
      fp('t', 'time', { distinctCount: 5000 })
    ]);
    expect(scores(profile, 'x')).toEqual({ a: 50, b: 35, c: 35, d: 15, e: 30, t: 40 });
  });

  it('gives a pre-aggregated key +25 and takes 30 × the null share', () => {
    const profile = prof([fp('k', 'dimension'), fp('n', 'dimension', { nullShare: 0.5 })], {
      preAggregated: true,
      groupKey: ['k']
    });
    expect(scores(profile, 'x')).toEqual({ k: 75, n: 35 });
  });

  it('breaks a tie by column order, then by path', () => {
    const profile = prof([fp('b', 'dimension'), fp('a', 'dimension')]);
    expect(rankFields(profile, 'x').map((r) => r.path)).toEqual(['b', 'a']);
    const sameOrder = { ...profile, fields: profile.fields.map((f) => ({ ...f, order: 0 })) };
    expect(rankFields(sameOrder, 'x').map((r) => r.path)).toEqual(['a', 'b']);
  });

  it('leaves array fields out', () => {
    expect(rankFields(prof([fp('tags', 'array'), fp('d', 'dimension')]), 'x')).toHaveLength(1);
  });

  it('gives each field a reason code with its facts', () => {
    const profile = prof(
      [
        fp('t', 'time'),
        fp('d', 'dimension'),
        fp('many', 'dimension', { distinctCount: 300 }),
        fp('k', 'dimension'),
        fp('m', 'measure', {
          numbers: { min: 1, max: 9, hasNegative: false, whole: true, meanAbs: 4 }
        }),
        fp('i', 'id'),
        fp('note', 'freeText', { labelLengthP90: 80 }),
        fp('o', 'other')
      ],
      { preAggregated: true, groupKey: ['k'] }
    );
    const reasons = Object.fromEntries(rankFields(profile, 'x').map((r) => [r.path, r.reason]));
    expect(reasons).toEqual({
      t: { code: 'date-span', days: 41 },
      d: { code: 'categories', count: 5 },
      many: { code: 'too-many-categories', count: 300 },
      k: { code: 'group-key', count: 5 },
      m: { code: 'numeric', min: 1, max: 9 },
      i: { code: 'identifier' },
      note: { code: 'free-text', p90: 80 },
      o: { code: 'other', type: 'mixed' }
    });
  });
});

describe('rankFields: the value slot', () => {
  it('scores a measure 40, +5 when its name says what it is', () => {
    const profile = prof([fp('a', 'measure'), fp('total', 'measure', { measureNamed: true })]);
    expect(scores(profile, 'value')).toEqual({ a: 40, total: 45 });
  });

  it('takes 30 × the null share, 40 for a constant, 30 for a sequence and 50 for an ID', () => {
    const profile = prof([
      fp('n', 'measure', { nullShare: 0.5 }),
      fp('c', 'dimension', { distinctCount: 1 }),
      fp('s', 'measure', { sequence: true }),
      fp('i', 'id')
    ]);
    expect(scores(profile, 'value')).toEqual({ n: 25, c: -40, s: 10, i: -50 });
  });

  it('gives a reason code', () => {
    const profile = prof([
      fp('r', 'measure', { measureKind: 'rate' }),
      fp('s', 'measure', { sequence: true }),
      fp('c', 'dimension', { distinctCount: 1 }),
      fp('d', 'dimension'),
      fp('i', 'id')
    ]);
    const reasons = Object.fromEntries(rankFields(profile, 'value').map((r) => [r.path, r.reason]));
    expect(reasons).toEqual({
      r: { code: 'measure', kind: 'rate' },
      s: { code: 'sequence' },
      c: { code: 'constant' },
      d: { code: 'not-a-measure', role: 'dimension' },
      i: { code: 'identifier' }
    });
  });
});

describe('rankFields: the split slot', () => {
  it('prefers a dimension with 2 to 8 values', () => {
    const profile = prof([
      fp('few', 'dimension', { distinctCount: 4 }),
      fp('some', 'dimension', { distinctCount: 12 }),
      fp('many', 'dimension', { distinctCount: 30 }),
      fp('t', 'time', { distinctCount: 5 }),
      fp('m', 'measure', { distinctCount: 5 })
    ]);
    expect(scores(profile, 'split')).toEqual({ few: 50, some: 35, many: 0, t: 0, m: 0 });
  });

  it('splits a grouped result only by its key', () => {
    const profile = prof([fp('k', 'dimension'), fp('other', 'dimension')], {
      preAggregated: true,
      groupKey: ['k']
    });
    expect(scores(profile, 'split')).toEqual({ k: 75, other: 0 });
  });
});
