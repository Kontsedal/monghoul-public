/**
 * The ClickHouse catalog locator:
 * a database, or an object in it. There is no schema level. The kind of an object comes from its
 * engine: `View`, `MaterializedView`, `Dictionary`, else a table.
 */

export type ClickhouseObjectKind = 'table' | 'view' | 'materialized-view' | 'dictionary';

export const CLICKHOUSE_OBJECT_KINDS: readonly ClickhouseObjectKind[] = [
  'dictionary',
  'materialized-view',
  'table',
  'view'
];

export type ClickhouseLocator =
  | { version: 1; providerId: 'clickhouse'; kind: 'database'; database: string }
  | {
      version: 1;
      providerId: 'clickhouse';
      kind: ClickhouseObjectKind;
      database: string;
      name: string;
    };

/** The kind an engine name gives (`system.tables.engine`). */
export function kindOfEngine(engine: string): ClickhouseObjectKind {
  if (engine === 'View') return 'view';
  if (engine === 'MaterializedView') return 'materialized-view';
  if (engine === 'Dictionary') return 'dictionary';
  return 'table';
}

/** The locator's identity as text: equal locators give equal text, and no two others do. */
export function clickhouseLocatorKeyText(locator: ClickhouseLocator): string {
  return JSON.stringify([
    1,
    'clickhouse',
    locator.kind,
    locator.database,
    'name' in locator ? locator.name : null
  ]);
}
