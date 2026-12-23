/**
 * The rows under an open SQL relation: one row per column, with its
 * type and its marks after the name, then an index row with its count and one row per index, as a
 * MongoDB collection's. PostgreSQL's indexes are `indexes`; ClickHouse's are `skip indexes`, and
 * its marks are the keys a column is in. SQLite's are its table's indexes, and a view has none; a
 * SQLite table shows its triggers too, because the root lists tables and views only. A wide table
 * shows its first 200 columns and a line that points to Details. The marks are words, never a
 * color alone.
 */
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import type { PostgresqlRelationDescription } from '@shared/providers/postgresql/postgresqlDescription';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import { type SidebarRow, statusRow } from '../rows/sidebar.rows';
import type { SqlRelationView } from './sidebar.sqlRelation';

/** The most column rows a relation draws; the Details window shows the rest. */
export const RELATION_COLUMN_CAP = 200;

interface ColumnFacts {
  name: string;
  type: string;
  /** The short marks after the type, and their spoken words. */
  marks: [string, string][];
  comment: string;
}

interface RelationFacts {
  columns: ColumnFacts[];
  indexLabel: string;
  /** Each index's name and title, or why the user may not read them. */
  indexes: { name: string; title: string }[] | { unavailable: string };
  /** SQLite: the table's triggers, which the tree's root does not list. */
  triggers?: string[];
}

function postgresqlFacts(described: PostgresqlRelationDescription): RelationFacts {
  const key = described.primaryKey?.columns ?? [];
  return {
    columns: described.columns.map((column) => {
      const marks: [string, string][] = [];
      if (key.includes(column.name)) marks.push(['PK', 'primary key']);
      if (described.foreignKeys.some((fk) => fk.columns.includes(column.name))) {
        marks.push(['FK', 'foreign key']);
      }
      if (!column.nullable && !key.includes(column.name)) marks.push(['not null', 'not null']);
      if (column.identity) marks.push(['identity', 'identity']);
      if (column.generated) marks.push(['generated', 'generated']);
      if (!column.privileges.select) marks.push(['no read', 'you cannot read it']);
      return { name: column.name, type: column.type, marks, comment: column.comment ?? '' };
    }),
    indexLabel: 'indexes',
    indexes: described.indexes.map((index) => ({ name: index.name, title: index.definition }))
  };
}

const CLICKHOUSE_KEY_MARKS = {
  primary: ['PK', 'primary key'],
  sorting: ['sorting key', 'sorting key'],
  partition: ['partition key', 'partition key'],
  sampling: ['sampling key', 'sampling key']
} as const;

function clickhouseFacts(described: ClickhouseObjectDescription): RelationFacts {
  const skip = described.skipIndexes;
  return {
    columns: described.columns.map((column) => {
      const marks: [string, string][] = column.keys.map((key) => [...CLICKHOUSE_KEY_MARKS[key]]);
      // MATERIALIZED, ALIAS and EPHEMERAL say how the value comes; DEFAULT only fills one in.
      if (column.defaultKind && column.defaultKind !== 'DEFAULT') {
        const word = column.defaultKind.toLowerCase();
        marks.push([word, word]);
      }
      return { name: column.name, type: column.type, marks, comment: column.comment };
    }),
    indexLabel: 'skip indexes',
    indexes:
      skip.state === 'unavailable'
        ? { unavailable: skip.reason }
        : skip.rows.map((index) => ({
            name: index.name,
            title: `${index.type}(${index.expression}) GRANULARITY ${index.granularity}`
          }))
  };
}

const SQLITE_STORAGE_MARKS = {
  normal: null,
  hidden: ['hidden', 'hidden'],
  'generated-virtual': ['generated', 'generated'],
  'generated-stored': ['generated', 'generated']
} as const;

function sqliteFacts(described: SqliteObjectDescription): RelationFacts {
  const facts = described.tableFacts;
  return {
    columns: described.columns.map((column) => {
      const marks: [string, string][] = [];
      const key = column.primaryKeyPosition > 0;
      if (key) marks.push(['PK', 'primary key']);
      // SQLite compares names with ASCII case folding.
      const folded = column.name.toLowerCase();
      if (facts?.foreignKeys.some((fk) => fk.from.some((from) => from.toLowerCase() === folded))) {
        marks.push(['FK', 'foreign key']);
      }
      if (column.notNull && !key) marks.push(['not null', 'not null']);
      const storage = SQLITE_STORAGE_MARKS[column.storage];
      if (storage) marks.push([...storage]);
      return { name: column.name, type: column.type, marks, comment: '' };
    }),
    indexLabel: 'indexes',
    indexes: (facts?.indexes ?? []).map((index) => ({
      name: index.name,
      title: index.columns
        .map((column) => `${column.name ?? '<expression>'}${column.descending ? ' DESC' : ''}`)
        .join(', ')
    })),
    triggers: facts?.triggers ?? []
  };
}

/** The rows under relation `rowId`, from its open view. */
export function relationChildRows(rowId: string, view: SqlRelationView | undefined): SidebarRow[] {
  if (!view || view.state === 'loading') {
    return [statusRow(rowId, { kind: 'note', text: 'Loading columns…', actions: [] })];
  }
  if (view.state === 'problem') {
    return [statusRow(rowId, { kind: 'error', text: view.text, actions: [] })];
  }
  const { description } = view;
  const facts =
    description.providerId === 'clickhouse'
      ? clickhouseFacts(description)
      : description.providerId === 'sqlite'
        ? sqliteFacts(description)
        : postgresqlFacts(description);
  const shown = facts.columns.slice(0, RELATION_COLUMN_CAP);
  const rows: SidebarRow[] = shown.map((column) => {
    const detail = [column.type, ...column.marks.map(([mark]) => mark)].join(' · ');
    return {
      id: `${rowId}|column|${column.name}`,
      label: {
        kind: 'column',
        text: column.name,
        detail,
        spoken: ['column', column.type, ...column.marks.map(([, words]) => words)].join(', ')
      },
      title: `${column.name}: ${detail}${column.comment ? `\n${column.comment}` : ''}`,
      stickyLevel: null
    };
  });
  if (facts.columns.length > shown.length) {
    rows.push(
      statusRow(`${rowId}|columns`, {
        kind: 'note',
        text: `${RELATION_COLUMN_CAP} of ${facts.columns.length} columns. Open Details for all.`,
        actions: []
      })
    );
  }
  const indexesId = `${rowId}|indexes`;
  if (!Array.isArray(facts.indexes)) {
    // A section the user may not read says why, in the place of its rows.
    rows.push({
      id: indexesId,
      label: { kind: 'text', text: facts.indexLabel },
      expandable: true,
      stickyLevel: null,
      children: [
        statusRow(indexesId, { kind: 'note', text: facts.indexes.unavailable, actions: [] })
      ]
    });
  } else if (facts.indexes.length > 0) {
    rows.push({
      id: indexesId,
      label: { kind: 'text', text: facts.indexLabel },
      expandable: true,
      stickyLevel: null,
      suffix: { count: facts.indexes.length },
      children: facts.indexes.map((index) => ({
        id: `${indexesId}|${index.name}`,
        label: { kind: 'index', text: index.name },
        title: index.title,
        stickyLevel: null
      }))
    });
  }
  const triggersId = `${rowId}|triggers`;
  if (facts.triggers && facts.triggers.length > 0) {
    rows.push({
      id: triggersId,
      label: { kind: 'text', text: 'triggers' },
      expandable: true,
      stickyLevel: null,
      suffix: { count: facts.triggers.length },
      children: facts.triggers.map((name) => ({
        id: `${triggersId}|${name}`,
        label: { kind: 'index', text: name },
        title: `Trigger ${name}`,
        stickyLevel: null
      }))
    });
  }
  return rows;
}
