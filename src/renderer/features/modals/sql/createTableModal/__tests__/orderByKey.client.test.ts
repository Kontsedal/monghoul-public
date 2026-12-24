import {
  keyOptions,
  keyParts,
  lastKeyPart,
  pickKeyColumn
} from '@renderer/features/modals/sql/createTableModal/orderByKey';
import { describe, expect, it } from 'vitest';

/**
 * ClickHouse Create Table's Order by pick: a pick completes the last part of the key and keeps the
 * parts before it. The commas of brackets and quoted names do not split the key.
 */

const COLUMNS = [
  { value: 'id', label: 'id' },
  { value: 'ts', label: 'ts' },
  { value: 'tag', label: 'tag' },
  { value: '`my col`', label: 'my col' }
];

describe('the Order by key text', () => {
  it('splits at the commas outside brackets and quotes, as the builder does', () => {
    expect(keyParts('')).toEqual(['']);
    expect(keyParts('id, ts')).toEqual(['id', 'ts']);
    expect(keyParts('toYYYYMM(ts), id')).toEqual(['toYYYYMM(ts)', 'id']);
    expect(keyParts('cityHash64(a, b), `x,y`, t')).toEqual(['cityHash64(a, b)', '`x,y`', 't']);
    expect(keyParts('id, ')).toEqual(['id', '']);
  });

  it('gives a pick the last part: it keeps the parts before it', () => {
    expect(pickKeyColumn('', 'ts')).toBe('ts');
    expect(pickKeyColumn('id', 'ts')).toBe('ts');
    expect(pickKeyColumn('id, ', 'ts')).toBe('id, ts');
    expect(pickKeyColumn('id,', 'ts')).toBe('id, ts');
    expect(pickKeyColumn('id, t', 'ts')).toBe('id, ts');
    expect(pickKeyColumn('toYYYYMM(ts), t', 'tag')).toBe('toYYYYMM(ts), tag');
    expect(pickKeyColumn('toYYYYMM(a, b)', 'ts')).toBe('ts');
    expect(pickKeyColumn('id, `my col`, ', 'ts')).toBe('id, `my col`, ts');
    expect(pickKeyColumn('id', '`my col`')).toBe('`my col`');
  });

  it('filters by the last part and leaves out a column the key holds', () => {
    expect(lastKeyPart('id, t')).toBe('t');
    expect(lastKeyPart('id, ')).toBe('');
    expect(lastKeyPart('toYYYYMM(ts)')).toBe('toYYYYMM(ts)');
    expect(keyOptions('', COLUMNS)).toEqual(COLUMNS);
    expect(keyOptions('id, t', COLUMNS).map((c) => c.value)).toEqual(['ts', 'tag', '`my col`']);
    expect(keyOptions('`my col`, id, ', COLUMNS).map((c) => c.value)).toEqual(['ts', 'tag']);
    // The part being typed is a query, not a held column.
    expect(keyOptions('id', COLUMNS)).toEqual(COLUMNS);
  });
});
