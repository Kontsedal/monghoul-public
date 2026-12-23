import {
  columnTypeOptions,
  SQLITE_STRICT_TYPES
} from '@shared/providers/sql/tableDesign/columnTypes';
import { describe, expect, it } from 'vitest';

/** The type suggestions of the table dialogs. */

describe('columnTypeOptions', () => {
  it('lists every SQLite suggestion for a plain table', () => {
    const all = columnTypeOptions('sqlite').map((option) => option.type);
    expect(all).toContain('NUMERIC');
    expect(all).toContain('BOOLEAN');
    expect(columnTypeOptions('sqlite', { strict: false })).toEqual(columnTypeOptions('sqlite'));
  });

  it('lists only the types a STRICT table takes, in the same order', () => {
    const strict = columnTypeOptions('sqlite', { strict: true }).map((option) => option.type);
    expect(strict).toEqual(['INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY']);
    expect(strict.every((type) => SQLITE_STRICT_TYPES.has(type.toUpperCase()))).toBe(true);
  });

  it('ignores strict on the other engines', () => {
    expect(columnTypeOptions('postgresql', { strict: true })).toEqual(
      columnTypeOptions('postgresql')
    );
    expect(columnTypeOptions('clickhouse', { strict: true })).toEqual(
      columnTypeOptions('clickhouse')
    );
  });
});
