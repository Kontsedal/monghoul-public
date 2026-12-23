import { describe, expect, it } from 'bun:test';
import {
  DEFAULT_CLICKHOUSE_TREE,
  type PostgresqlTreeOptions,
  showsClickhouseSystemDatabases,
  withClickhouseSystemDatabases
} from '@shared/providers/providerUiState';

/**
 * The ClickHouse form's "Show system databases": it reads and writes the database filter that hides
 * the system databases by default, and keeps the other names.
 */

const tree = (patch: Partial<PostgresqlTreeOptions>): PostgresqlTreeOptions => ({
  ...DEFAULT_CLICKHOUSE_TREE,
  ...patch
});

describe("ClickHouse's system databases in the database filter", () => {
  it('the default hides them; showing them takes them out of an ignore filter', () => {
    expect(showsClickhouseSystemDatabases(DEFAULT_CLICKHOUSE_TREE)).toBe(false);
    const ignore = tree({ filteredDatabases: ['system', 'logs', 'information_schema'] });
    expect(withClickhouseSystemDatabases(ignore, true).filteredDatabases).toEqual(['logs']);
    expect(
      withClickhouseSystemDatabases(tree({ filteredDatabases: ['logs'] }), false).filteredDatabases
    ).toEqual(['logs', 'system', 'INFORMATION_SCHEMA', 'information_schema']);
    expect(showsClickhouseSystemDatabases(tree({ filteredDatabases: ['logs'] }))).toBe(true);
  });

  it('an allow filter lists them to show them, and an empty one shows every database', () => {
    expect(
      showsClickhouseSystemDatabases(tree({ dbFilterMode: 'allow', filteredDatabases: [] }))
    ).toBe(true);
    const allow = tree({ dbFilterMode: 'allow', filteredDatabases: ['events'] });
    expect(showsClickhouseSystemDatabases(allow)).toBe(false);
    const shown = withClickhouseSystemDatabases(allow, true);
    expect(shown).toEqual({
      dbFilterMode: 'allow',
      filteredDatabases: ['events', 'system', 'INFORMATION_SCHEMA', 'information_schema']
    });
    expect(showsClickhouseSystemDatabases({ ...allow, ...shown })).toBe(true);
    expect(withClickhouseSystemDatabases({ ...allow, ...shown }, false).filteredDatabases).toEqual([
      'events'
    ]);
  });

  it('an allow filter with no other name hides them as an ignore filter', () => {
    for (const filteredDatabases of [[], ['system', 'information_schema']]) {
      const allow = tree({ dbFilterMode: 'allow', filteredDatabases });
      const hidden = withClickhouseSystemDatabases(allow, false);
      expect(hidden).toEqual({
        dbFilterMode: 'ignore',
        filteredDatabases: ['system', 'INFORMATION_SCHEMA', 'information_schema']
      });
      expect(showsClickhouseSystemDatabases({ ...allow, ...hidden })).toBe(false);
    }
  });
});
