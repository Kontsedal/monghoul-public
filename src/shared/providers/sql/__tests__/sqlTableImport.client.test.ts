import {
  mappingProblem,
  requiredColumns,
  type SqlImportTable,
  suggestMapping
} from '@shared/providers/sql/sqlTableImport';
import { describe, expect, it } from 'vitest';

/**
 * The column map of an Import into Table: the default map by name, then by name in any case; the
 * columns that must have a value; and every reason the map cannot import, which the window and the
 * sidecar both ask.
 */

const TABLE: SqlImportTable = {
  columns: [
    { name: 'id', type: 'integer', nullable: false, hasDefault: false, inKey: true, refusal: null },
    { name: 'Note', type: 'text', nullable: true, hasDefault: false, inKey: false, refusal: null },
    {
      name: 'made',
      type: 'timestamptz',
      nullable: false,
      hasDefault: true,
      inKey: false,
      refusal: null
    },
    {
      name: 'total',
      type: 'numeric',
      nullable: true,
      hasDefault: false,
      inKey: false,
      refusal: 'total is a generated column.'
    }
  ],
  primaryKey: ['id'],
  fingerprint: 'fp'
};

describe('suggestMapping and requiredColumns', () => {
  it('maps a field to the same name, else the same name in any case, never a refused column', () => {
    expect(suggestMapping(['ID', 'note', 'total', 'x'], TABLE)).toEqual([
      { field: 'ID', column: 'id' },
      { field: 'note', column: 'Note' }
    ]);
    expect(requiredColumns(TABLE)).toEqual(['id']);
  });
});

describe('mappingProblem', () => {
  const map = (...pairs: [string, string][]) => pairs.map(([field, column]) => ({ field, column }));

  it('passes a map with every required column', () => {
    expect(mappingProblem(TABLE, map(['a', 'id']), 'insert')).toBeNull();
    expect(mappingProblem(TABLE, map(['a', 'id'], ['b', 'Note']), 'upsert')).toBeNull();
  });

  it('names an empty map, an unknown or refused column, a column twice and a required one left out', () => {
    expect(mappingProblem(TABLE, [], 'insert')).toBe('Map at least one field to a column.');
    expect(mappingProblem(TABLE, map(['a', 'nope']), 'insert')).toBe(
      'The table has no column nope.'
    );
    expect(mappingProblem(TABLE, map(['a', 'id'], ['b', 'total']), 'insert')).toBe(
      'total is a generated column.'
    );
    expect(mappingProblem(TABLE, map(['a', 'id'], ['b', 'id']), 'insert')).toBe(
      'Two fields are mapped to id.'
    );
    expect(mappingProblem(TABLE, map(['b', 'Note']), 'insert')).toBe(
      'Map a field to id: it has no default and cannot be NULL.'
    );
  });

  it('an upsert needs a primary key, and all of it mapped', () => {
    const noKey = { ...TABLE, primaryKey: [] };
    expect(mappingProblem(noKey, map(['a', 'id']), 'upsert')).toBe(
      'Upsert needs a table with a primary key.'
    );
    const twoKeys = { ...TABLE, primaryKey: ['id', 'Note'] };
    expect(mappingProblem(twoKeys, map(['a', 'id']), 'upsert')).toBe(
      'Upsert needs the primary key mapped: Note.'
    );
  });

  it('an engine with no upsert says so first, whatever the map; Insert is not touched', () => {
    const noUpsert = { ...TABLE, upsertDisabled: 'ClickHouse has no upsert.' };
    expect(mappingProblem(noUpsert, [], 'upsert')).toBe('ClickHouse has no upsert.');
    expect(mappingProblem(noUpsert, map(['a', 'id']), 'insert')).toBeNull();
  });
});
