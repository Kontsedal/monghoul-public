import type { CollectionSchema, SchemaCuration, SchemaField } from '@shared/connectionTypes';
import {
  applyCurationEdit,
  asLegacySchema,
  curationChangeCount,
  DEFAULT_SCHEMA_RULES,
  defaultCuration,
  detectedValues,
  fieldsWithValues,
  legacyEdits,
  projectSchema,
  withLegacyEdits
} from '@shared/schemaCuration';
import { describe, expect, it } from 'vitest';

const AT = '2026-09-30T12:00:00.000Z';

const status: SchemaField = {
  name: 'status',
  types: ['string'],
  count: 100,
  values: [
    { value: 'shipped', type: 'string', count: 60 },
    { value: 'processing', type: 'string', count: 40 }
  ]
};

function schemaOf(fields: SchemaField[], extra: Partial<CollectionSchema> = {}): CollectionSchema {
  return { fields, sampleSize: 100, analyzedAt: AT, version: 2, ...extra };
}

describe('detectedValues', () => {
  it('gives the values of a field that repeats enough, most frequent first', () => {
    expect(detectedValues(status, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual([
      'shipped',
      'processing'
    ]);
  });

  it('never counts a null as a value seen', () => {
    // 95 nulls and 5 unique strings: before 2026-09-30 the ratio divided by 100 and passed.
    const sparse: SchemaField = {
      name: 'note',
      types: ['null', 'string'],
      count: 100,
      values: ['a', 'b', 'c', 'd', 'e'].map((value) => ({ value, type: 'string', count: 1 }))
    };
    expect(detectedValues(sparse, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual([]);
  });

  it('leaves numbers and array items out when the rules say so', () => {
    const mixed: SchemaField = {
      name: 'x',
      types: ['Int32'],
      count: 50,
      values: [
        { value: '1', type: 'Int32', count: 25 },
        { value: 'vip', type: 'string', count: 25, item: true }
      ]
    };
    const rules = { ...DEFAULT_SCHEMA_RULES, includeNumbers: false, includeArrayItems: false };
    expect(detectedValues(mixed, rules, undefined, false)).toEqual([]);
    expect(detectedValues(mixed, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual(['1', 'vip']);
  });

  it('takes every tracked value for "always", even past 50, and none for "never"', () => {
    const rare: SchemaField = {
      name: 'cancelledBy',
      types: ['string'],
      count: 9,
      values: [
        { value: 'customer', type: 'string', count: 6 },
        { value: 'system', type: 'string', count: 3 }
      ]
    };
    expect(detectedValues(rare, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual([]);
    expect(detectedValues(rare, DEFAULT_SCHEMA_RULES, 'always', false)).toEqual([
      'customer',
      'system'
    ]);
    expect(detectedValues(status, DEFAULT_SCHEMA_RULES, 'never', false)).toEqual([]);
    // A path with more than 50 values keeps its first 50. The rules never offer them, and
    // "always" does. Before 2026-10-01 "always" gave nothing here.
    const overflowed: SchemaField = { ...status, valuesOverflow: true };
    expect(detectedValues(overflowed, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual([]);
    expect(detectedValues(overflowed, DEFAULT_SCHEMA_RULES, 'always', false)).toEqual([
      'shipped',
      'processing'
    ]);
  });

  it('merges 1 and "1" into one offered value', () => {
    const both: SchemaField = {
      name: 'code',
      types: ['Int32', 'string'],
      count: 20,
      values: [
        { value: '1', type: 'Int32', count: 10 },
        { value: '1', type: 'string', count: 10 }
      ]
    };
    expect(detectedValues(both, DEFAULT_SCHEMA_RULES, undefined, false)).toEqual(['1']);
  });
});

describe('applyCurationEdit', () => {
  const path = ['status'];

  it('adds and removes values, and each undoes the other', () => {
    let curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'addValue', path, value: 'on-hold' },
      AT
    );
    expect(curation.fields).toEqual([{ path, edits: [{ value: 'on-hold', kind: 'add', at: AT }] }]);
    curation = applyCurationEdit(curation, { kind: 'removeValue', path, value: 'on-hold' }, AT);
    expect(curation.fields).toEqual([]);
  });

  it('keeps a removal until it is undone', () => {
    let curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'removeValue', path, value: 'shipped' },
      AT
    );
    expect(curationChangeCount(curation)).toBe(1);
    curation = applyCurationEdit(curation, { kind: 'undoEdit', path, value: 'shipped' }, AT);
    expect(curationChangeCount(curation)).toBe(0);
  });

  it('sets and clears a mode, and a reset clears everything', () => {
    let curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'setMode', path, mode: 'never' },
      AT
    );
    expect(curation.fields[0]?.mode).toBe('never');
    curation = applyCurationEdit(curation, { kind: 'setMode', path, mode: 'auto' }, AT);
    expect(curation.fields).toEqual([]);
    curation = applyCurationEdit(curation, { kind: 'setMode', path, mode: 'always' }, AT);
    expect(applyCurationEdit(curation, { kind: 'reset' }, AT)).toEqual(defaultCuration());
  });

  it('keeps the rules inside what the analyzer tracks', () => {
    const curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'setRules', rules: { ...DEFAULT_SCHEMA_RULES, maxValues: 500, maxRatio: 0 } },
      AT
    );
    expect(curation.rules.maxValues).toBe(50);
    expect(curation.rules.maxRatio).toBe(0.01);
  });
});

describe('projectSchema', () => {
  it('applies the edits to the detected values, nested fields included', () => {
    const shipping: SchemaField = {
      name: 'shipping',
      types: ['object'],
      count: 100,
      nested: [{ ...status, name: 'method' }]
    };
    let curation: SchemaCuration = defaultCuration();
    curation = applyCurationEdit(
      curation,
      { kind: 'addValue', path: ['status'], value: 'on-hold' },
      AT
    );
    curation = applyCurationEdit(
      curation,
      { kind: 'removeValue', path: ['shipping', 'method'], value: 'processing' },
      AT
    );
    const projected = projectSchema(schemaOf([status, shipping]), curation);
    expect(projected.fields[0]?.enumValues).toEqual(['shipped', 'processing', 'on-hold']);
    expect(projected.fields[1]?.nested?.[0]?.enumValues).toEqual(['shipped']);
  });

  it('lets "never" win over an added value', () => {
    let curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'addValue', path: ['status'], value: 'x' },
      AT
    );
    curation = applyCurationEdit(
      curation,
      { kind: 'setMode', path: ['status'], mode: 'never' },
      AT
    );
    expect(projectSchema(schemaOf([status]), curation).fields[0]?.enumValues).toBeUndefined();
  });

  it('keeps an old schema offering its values, since it has no counts to judge them by', () => {
    const old: CollectionSchema = {
      fields: [{ name: 'tier', types: ['string'], count: 3, enumValues: ['gold', 'silver'] }],
      sampleSize: 3,
      analyzedAt: AT
    };
    const legacy = asLegacySchema(old);
    const curation = applyCurationEdit(
      defaultCuration(),
      { kind: 'removeValue', path: ['tier'], value: 'gold' },
      AT
    );
    expect(projectSchema(legacy, curation).fields[0]?.enumValues).toEqual(['silver']);
    expect(projectSchema(legacy, defaultCuration()).fields[0]?.enumValues).toEqual([
      'gold',
      'silver'
    ]);
  });
});

describe('legacyEdits', () => {
  it('keeps every old value the new rules do not offer, and skips a field that is gone', () => {
    const previous: SchemaField[] = [
      { name: 'status', types: ['string'], count: 5, enumValues: ['shipped', 'on-hold'] },
      { name: 'name', types: ['string'], count: 5, enumValues: ['Ada', 'Bo'] },
      { name: 'gone', types: ['string'], count: 5, enumValues: ['x'] }
    ];
    const next: SchemaField[] = [
      status,
      {
        name: 'name',
        types: ['string'],
        count: 100,
        values: Array.from({ length: 40 }, (_, i) => ({ value: `n${i}`, type: 'string', count: 1 }))
      }
    ];
    // `name` has 40 distinct values now, so the rules give it none. An old schema cannot tell a
    // value the user added from a detected one, so its values are kept too.
    const kept = legacyEdits(previous, next, defaultCuration(), AT);
    expect(kept).toEqual([
      { path: ['status'], edits: [{ value: 'on-hold', kind: 'add', at: AT, legacy: true }] },
      {
        path: ['name'],
        edits: [
          { value: 'Ada', kind: 'add', at: AT, legacy: true },
          { value: 'Bo', kind: 'add', at: AT, legacy: true }
        ]
      }
    ]);
    const curation = withLegacyEdits(defaultCuration(), kept);
    const projected = projectSchema(schemaOf(next), curation);
    expect(projected.fields[0]?.enumValues).toEqual(['shipped', 'processing', 'on-hold']);
    expect(projected.fields[1]?.enumValues).toEqual(['Ada', 'Bo']);
  });
});

describe('fieldsWithValues', () => {
  it('counts the fields the rules give values, for the rules preview', () => {
    const tags: SchemaField = {
      name: 'tags',
      types: ['array<string>'],
      count: 100,
      values: [{ value: 'vip', type: 'string', count: 30, item: true }]
    };
    const schema = schemaOf([status, tags]);
    expect(fieldsWithValues(schema, defaultCuration()).count).toBe(2);
    const noItems = applyCurationEdit(
      defaultCuration(),
      { kind: 'setRules', rules: { ...DEFAULT_SCHEMA_RULES, includeArrayItems: false } },
      AT
    );
    expect(fieldsWithValues(schema, noItems).paths).toEqual([['status']]);
  });
});
