import {
  CLICKHOUSE_ENUM_LABELS_MAX,
  clickhouseEnumLabels,
  clickhouseUnescape,
  editBaseType
} from '@shared/providers/clickhouse/clickhouseEnum';
import { describe, expect, it } from 'vitest';

describe('clickhouseEnumLabels', () => {
  it('reads the labels in order, with negative values and escapes', () => {
    expect(clickhouseEnumLabels("Enum8('new' = 1, 'paid' = -2, 'done' = 3)")).toEqual([
      'new',
      'paid',
      'done'
    ]);
    expect(
      clickhouseEnumLabels("Enum16('it\\'s' = 1, 'a, b = c' = 2, 'back\\\\slash' = 3)")
    ).toEqual(["it's", 'a, b = c', 'back\\slash']);
  });

  it('reads through Nullable and LowCardinality, in any order', () => {
    expect(clickhouseEnumLabels("Nullable(Enum8('a' = 1))")).toEqual(['a']);
    expect(clickhouseEnumLabels("LowCardinality(Nullable(Enum8('a' = 1, 'b' = 2)))")).toEqual([
      'a',
      'b'
    ]);
    expect(editBaseType(' LowCardinality(Nullable(String)) ')).toBe('String');
  });

  it('gives null for an array of an enum, another type and too many labels', () => {
    expect(clickhouseEnumLabels("Array(Enum8('a' = 1))")).toBeNull();
    expect(clickhouseEnumLabels('String')).toBeNull();
    expect(clickhouseEnumLabels('Enum8()')).toBeNull();
    const wide = Array.from({ length: CLICKHOUSE_ENUM_LABELS_MAX + 1 }, (_, i) => `'v${i}' = ${i}`);
    expect(clickhouseEnumLabels(`Enum16(${wide.join(', ')})`)).toBeNull();
  });
});

describe('clickhouseUnescape', () => {
  it('reads a label as the server does: control escapes, hex and any other character', () => {
    expect(
      clickhouseEnumLabels(
        "Enum8('line\\nbreak' = 1, 'tab\\there' = 2, 'it\\'s' = 3, 'nul\\0' = 4)"
      )
    ).toEqual(['line\nbreak', 'tab\there', "it's", 'nul\0']);
    expect(clickhouseUnescape('a\\x41\\\\b')).toBe('aA\\b');
    expect(clickhouseUnescape('\\q')).toBe('q');
  });
});
