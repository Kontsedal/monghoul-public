import { describe, expect, it } from 'bun:test';
import {
  browseQuery,
  PG_DEFINITION_CAP_BYTES,
  PG_DESCRIPTION_TEXT_CAP,
  quoteIdentifier
} from '@shared/providers/postgresql/postgresqlDescription';
import { capDefinition, capText } from '@sidecar/providers/postgresql/catalog/postgresqlDescribe';

/** The description helpers: the quoted Browse SELECT and the 1 MiB definition cap. */

const col = (name: string, select = true) => ({
  name,
  privileges: { select, insert: false, update: false }
});

describe('quoteIdentifier', () => {
  it('quotes a name and doubles an inner quote; dots and case stay', () => {
    expect(quoteIdentifier('orders')).toBe('"orders"');
    expect(quoteIdentifier('has space "and quote"')).toBe('"has space ""and quote"""');
    expect(quoteIdentifier('a.b')).toBe('"a.b"');
    expect(quoteIdentifier('MiXeD')).toBe('"MiXeD"');
  });
});

describe('browseQuery', () => {
  it('selects the readable columns by name, ordered by a readable primary key, with no LIMIT', () => {
    expect(browseQuery('sales', 'orders', [col('id'), col('total')], ['id'])).toEqual({
      state: 'available',
      sql: 'SELECT "id", "total" FROM "sales"."orders" ORDER BY "id"',
      ordered: true
    });
  });

  it('leaves out an unreadable column, and orders by no key it cannot read', () => {
    expect(browseQuery('s', 't', [col('id', false), col('v')], ['id'])).toEqual({
      state: 'available',
      sql: 'SELECT "v" FROM "s"."t"',
      ordered: false
    });
    expect(browseQuery('s', 't', [col('a'), col('b')], ['a', 'b'])).toMatchObject({
      sql: 'SELECT "a", "b" FROM "s"."t" ORDER BY "a", "b"'
    });
  });

  it('a relation with no key is not ordered; no readable column means no Browse', () => {
    expect(browseQuery('s', 't', [col('v')], null)).toMatchObject({ ordered: false });
    expect(browseQuery('s', 't', [col('v')], [])).toMatchObject({ ordered: false });
    expect(browseQuery('s', 't', [col('v', false)], null)).toEqual({
      state: 'unavailable',
      reason: "The connection's user cannot read any column of this relation."
    });
  });

  it('quotes every identifier: quotes, dots, case and Unicode survive', () => {
    expect(browseQuery('a.b', 'has space "and quote"', [col('Ünï "x"')], null)).toMatchObject({
      sql: 'SELECT "Ünï ""x""" FROM "a.b"."has space ""and quote"""'
    });
  });
});

describe('capDefinition', () => {
  it('keeps a text under the cap, with the server mark', () => {
    expect(capDefinition('abc', false)).toEqual({
      state: 'available',
      text: 'abc',
      truncated: false
    });
    expect(capDefinition('abc', true)).toEqual({
      state: 'available',
      text: 'abc',
      truncated: true
    });
  });

  it('cuts at the cap on a character boundary, never inside a UTF-8 sequence', () => {
    const text = `${'a'.repeat(PG_DEFINITION_CAP_BYTES - 1)}é${'b'.repeat(10)}`;
    const capped = capDefinition(text, false);
    if (capped.state !== 'available') throw new Error('expected a definition');
    expect(capped.truncated).toBe(true);
    expect(Buffer.byteLength(capped.text, 'utf8')).toBeLessThanOrEqual(PG_DEFINITION_CAP_BYTES);
    expect(capped.text.endsWith('a')).toBe(true);
    const emoji = `${'a'.repeat(PG_DEFINITION_CAP_BYTES - 2)}😀`;
    const cut = capDefinition(emoji, false);
    if (cut.state !== 'available') throw new Error('expected a definition');
    expect(cut.text).toBe('a'.repeat(PG_DEFINITION_CAP_BYTES - 2));
  });

  it('a text of exactly the cap stays whole', () => {
    const text = 'a'.repeat(PG_DEFINITION_CAP_BYTES);
    expect(capDefinition(text, false)).toEqual({ state: 'available', text, truncated: false });
  });
});

describe('capText', () => {
  it('keeps null, a short text and a text of exactly the cap whole', () => {
    expect(capText(null)).toBeNull();
    expect(capText('now()')).toBe('now()');
    const full = 'a'.repeat(PG_DESCRIPTION_TEXT_CAP);
    expect(capText(full)).toBe(full);
  });

  it('cuts a longer text at the cap in characters and marks it', () => {
    const text = `${'a'.repeat(PG_DESCRIPTION_TEXT_CAP)}b`;
    expect(capText(text)).toBe(`${'a'.repeat(PG_DESCRIPTION_TEXT_CAP)}…`);
  });

  it('counts a character outside the BMP as one, and never cuts its pair', () => {
    // The cap in characters is twice the cap in UTF-16 units here, and the text stays whole.
    const emoji = '😀'.repeat(PG_DESCRIPTION_TEXT_CAP);
    expect(capText(emoji)).toBe(emoji);
    const over = `${'😀'.repeat(PG_DESCRIPTION_TEXT_CAP)}x`;
    expect(capText(over)).toBe(`${emoji}…`);
  });
});
