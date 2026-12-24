import { isBooleanType } from '@renderer/features/sqlQuery/edit/providerMutationDraft';
import {
  booleanWriteOf,
  choiceTakes,
  editValueOf
} from '@renderer/features/sqlQuery/edit/providerQuery.editValue';
import { describe, expect, it } from 'vitest';

/**
 * The true and false choice of a SQL edit: PostgreSQL and ClickHouse write the words by the exact
 * type name, SQLite writes 1 and 0 in a column whose declared type has BOOL in it, and a SQLite
 * cell opens the choice only on 0 or 1.
 */

describe('booleanWriteOf', () => {
  it.each([
    ['boolean', 'words', 'words'],
    ['Nullable(Bool)', 'words', 'words'],
    ['text', 'words', null],
    // The PostgreSQL and ClickHouse rule stays exact: an upper-case name is no boolean there.
    ['BOOLEAN', 'words', null],
    ['BOOLEAN', 'bits', 'bits'],
    ['boolean', 'bits', 'bits'],
    ['bool', 'bits', 'bits'],
    ['TINYBOOL(1)', 'bits', 'bits'],
    ['INTEGER', 'bits', null],
    ['', 'bits', null]
  ] as const)('%s with the %s rule is %s', (type, booleans, write) => {
    expect(booleanWriteOf(type, booleans)).toBe(write);
  });

  it("takes PostgreSQL's boolean OID, and no OID on SQLite", () => {
    expect(booleanWriteOf('flag_domain', 'words', 16)).toBe('words');
    expect(booleanWriteOf('INTEGER', 'bits', 16)).toBeNull();
  });

  it('leaves isBooleanType exact', () => {
    expect(isBooleanType('boolean')).toBe(true);
    expect(isBooleanType('BOOLEAN')).toBe(false);
  });
});

describe('choiceTakes', () => {
  it('takes any value for the words, and 0 or 1 only for 1 and 0', () => {
    expect(choiceTakes('words', 'yes')).toBe(true);
    expect(choiceTakes('bits', '0')).toBe(true);
    expect(choiceTakes('bits', '1')).toBe(true);
    for (const text of ['yes', 'true', '2', '1.0', ' 1', '']) {
      expect(choiceTakes('bits', text)).toBe(false);
    }
  });
});

describe('editValueOf', () => {
  it('stages the words, or 1 and 0, and NULL and DEFAULT as they are', () => {
    expect(editValueOf('boolean', 'true')).toEqual({ kind: 'value', text: 'true' });
    expect(editValueOf('boolean', 'true', true)).toEqual({ kind: 'value', text: '1' });
    expect(editValueOf('value', 'false', true)).toEqual({ kind: 'value', text: '0' });
    expect(editValueOf('null', '', true)).toEqual({ kind: 'null' });
    expect(editValueOf('default', 'x')).toEqual({ kind: 'default' });
    expect(editValueOf('value', 'yes')).toEqual({ kind: 'value', text: 'yes' });
  });
});
