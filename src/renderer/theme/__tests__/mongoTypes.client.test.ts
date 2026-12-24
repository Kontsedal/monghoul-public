/**
 * The MongoDB type → CSS-variable mapping. Pure functions over a lookup table, and the one
 * piece of the theme layer that a DOM test genuinely cannot reach: both helpers return a
 * **nested** `var()` fallback, which happy-dom refuses to parse — it drops the whole
 * declaration, so an element styled with one of these has no `style` attribute at all in the
 * test environment. Asserting the strings here is what covers the colour path for every
 * caller (schemaModal, generateDataModal, stagePreview, treeHighlight, visualView).
 *
 * The alias table is the interesting half: it exists because type names reach these helpers
 * from several sources that spell them differently — a sampled schema says `objectId`, a
 * BSON `__type` says `objectId`, a raw `typeof` says `number`, and the shell-ish spellings
 * (`oid`, `int`, `bool`) show up in hand-written stage previews. Matching is
 * case-insensitive and trimmed for the same reason.
 */
import { getMongoTypeBgCSS, getMongoTypeColorCSS } from '@renderer/theme/mongoTypes';
import { describe, expect, it } from 'vitest';

describe('getMongoTypeColorCSS', () => {
  it('maps a canonical type to its own variable, with a foreground fallback', () => {
    expect(getMongoTypeColorCSS('objectId')).toBe(
      'var(--color-mongo-type-objectId, var(--color-foreground-tertiary))'
    );
  });

  it.each([
    ['string', 'string'],
    ['number', 'number'],
    ['boolean', 'boolean'],
    ['date', 'date'],
    ['objectId', 'objectId'],
    ['decimal128', 'decimal128'],
    ['long', 'long'],
    ['int32', 'int32'],
    ['double', 'double'],
    ['binary', 'binary'],
    ['uuid', 'uuid'],
    ['regexp', 'regexp'],
    ['object', 'object'],
    ['array', 'array'],
    ['null', 'null'],
    ['undefined', 'undefined'],
    ['minKey', 'minKey'],
    ['maxKey', 'maxKey'],
    ['symbol', 'symbol'],
    ['code', 'code'],
    ['dbRef', 'dbRef'],
    ['timestamp', 'timestamp']
  ])('passes the canonical name %s through unchanged', (input, expected) => {
    expect(getMongoTypeColorCSS(input)).toContain(`--color-mongo-type-${expected},`);
  });

  it.each([
    ['str', 'string'],
    ['num', 'number'],
    ['int', 'int32'],
    ['integer', 'int32'],
    ['int64', 'long'],
    ['float', 'double'],
    ['decimal', 'decimal128'],
    ['bool', 'boolean'],
    ['oid', 'objectId'],
    ['datetime', 'date'],
    ['bin', 'binary'],
    ['guid', 'uuid'],
    ['regex', 'regexp'],
    ['obj', 'object'],
    ['arr', 'array'],
    ['minkey', 'minKey'],
    ['maxkey', 'maxKey'],
    ['ref', 'dbRef']
  ])('resolves the alias %s to %s', (alias, canonical) => {
    expect(getMongoTypeColorCSS(alias)).toContain(`--color-mongo-type-${canonical},`);
  });

  it('is case-insensitive and tolerates surrounding whitespace', () => {
    const expected = getMongoTypeColorCSS('objectId');
    expect(getMongoTypeColorCSS('OBJECTID')).toBe(expected);
    expect(getMongoTypeColorCSS('  ObjectId  ')).toBe(expected);
  });

  it('falls back to the null colour for a name it does not know', () => {
    expect(getMongoTypeColorCSS('notAType')).toContain('--color-mongo-type-null,');
  });

  it('falls back to the null colour for a non-string, rather than throwing', () => {
    for (const value of [undefined, null, 42, {}, []]) {
      expect(getMongoTypeColorCSS(value)).toContain('--color-mongo-type-null,');
    }
  });
});

describe('getMongoTypeBgCSS', () => {
  it('maps to the -bg variable, with a grey rgba fallback', () => {
    expect(getMongoTypeBgCSS('string')).toBe(
      'var(--color-mongo-type-string-bg, rgba(107, 114, 128, 0.2))'
    );
  });

  it('resolves aliases the same way the colour helper does', () => {
    expect(getMongoTypeBgCSS('oid')).toContain('--color-mongo-type-objectId-bg,');
  });

  it('falls back to the null background for an unknown name', () => {
    expect(getMongoTypeBgCSS('notAType')).toContain('--color-mongo-type-null-bg,');
  });
});
