/**
 * Pure derivations for the import-database modal: the breadcrumb and the available-database
 * list. They are pure functions because the read they depend on stays on the bridge side.
 */

import {
  breadcrumbFor,
  connectionLabel,
  databaseNames
} from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.helpers';
import { describe, expect, it } from 'vitest';

describe('databaseNames', () => {
  it("lists the names of the connection's cached databases listing", () => {
    expect(databaseNames({ items: [{ name: 'a' }, { name: 'b' }] })).toEqual(['a', 'b']);
  });

  it('is empty when the listing holds none, or is not loaded yet', () => {
    expect(databaseNames({ items: [] })).toEqual([]);
    expect(databaseNames(undefined)).toEqual([]);
  });
});

describe('connectionLabel', () => {
  it('prefers the connection name', () => {
    expect(connectionLabel({ name: 'Local MongoDB' }, 'conn-1')).toBe('Local MongoDB');
  });

  it('falls back to the id when the connection is unknown or unnamed', () => {
    expect(connectionLabel(undefined, 'conn-1')).toBe('conn-1');
    expect(connectionLabel({ name: '' }, 'conn-1')).toBe('conn-1');
  });
});

describe('breadcrumbFor', () => {
  it('highlights the target database when one is chosen', () => {
    expect(breadcrumbFor('Local MongoDB', 'testdb')).toEqual([
      { label: 'Local MongoDB' },
      { label: 'testdb', highlight: true }
    ]);
  });

  it('shows only the connection until a database is chosen', () => {
    expect(breadcrumbFor('Local MongoDB', '')).toEqual([{ label: 'Local MongoDB' }]);
  });
});
