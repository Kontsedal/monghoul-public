/**
 * A table's facts for the SQL table dialogs, from the tree's description of it
 * on each engine: its column names for Add Column's position and Create Index's key picker, a
 * PostgreSQL table's partitioning, and the columns and options Create Table Like This copies.
 *
 * The copy follows two rules. A PostgreSQL default of `nextval(...)` is not copied, and the column
 * gets identity By default, because the copy must not share the source's sequence. A generated
 * column becomes a plain column: its expression is not in the description's fields.
 */

import { clickhouseTreeDescriptionQuery } from '@renderer/data/queries/catalog/clickhouseCatalog';
import { postgresqlTreeDescriptionQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { sqliteTreeDescriptionQuery } from '@renderer/data/queries/catalog/sqliteCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import type { AppDeps } from '@renderer/platform/deps';
import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import type {
  PostgresqlRelationDescription,
  PostgresqlResourceDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import type { CopyColumn } from '@shared/providers/sql/tableDesign/copyStatements';
import type {
  ColumnDesign,
  CreateTableDesign,
  TableTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';

export interface TableFacts {
  columnNames: string[];
  /** A PostgreSQL partitioned table: CREATE INDEX CONCURRENTLY does not run on it. */
  partitioned: boolean;
  /** ClickHouse's engine name, such as `MergeTree`. */
  engine: string | null;
  /** The columns a Create Table Like This starts with. */
  columns: ColumnDesign[];
  /** The table options a copy starts with. */
  options: Partial<CreateTableDesign>;
  /** The names of the generated columns, which the copy makes plain. */
  generated: string[];
  /** The columns Copy as SELECT, INSERT and UPDATE write. */
  copyColumns: CopyColumn[];
}

/** A relation's kind, as each engine's locator names it. */
export type RelationKind = 'table' | 'view' | 'materialized-view' | 'foreign-table';

const INTEGER_TYPES = /^(smallint|integer|bigint)$/;

const isRelationDescription = (
  description: PostgresqlResourceDescription
): description is PostgresqlRelationDescription => 'columns' in description;

function postgresqlFacts(description: PostgresqlRelationDescription): TableFacts {
  const keys = description.primaryKey?.columns ?? [];
  const generated: string[] = [];
  const columns = description.columns.map((column): ColumnDesign => {
    if (column.generated !== null) generated.push(column.name);
    const sequence = (column.default ?? '').startsWith('nextval(');
    return {
      name: column.name,
      type: column.type,
      nullable: column.nullable,
      defaultExpression: sequence || column.generated !== null ? '' : (column.default ?? ''),
      primaryKey: keys.includes(column.name),
      unique: false,
      references: null,
      identity:
        column.identity ?? (sequence && INTEGER_TYPES.test(column.type) ? 'by-default' : 'none')
    };
  });
  return {
    copyColumns: description.columns.map((column) => ({
      name: column.name,
      type: column.type,
      writable: column.generated === null && column.identity !== 'always',
      key: keys.includes(column.name)
    })),
    columnNames: description.columns.map((column) => column.name),
    partitioned: 'partitioned' in description && description.partitioned === true,
    engine: null,
    columns,
    options: {},
    generated
  };
}

/**
 * Whether the CREATE TABLE text declares its key AUTOINCREMENT. The word counts only as the keyword
 * after PRIMARY KEY, so a comment, a string or a name that holds it does not.
 */
export function declaresAutoincrement(sql: string): boolean {
  const code = sql.replace(
    /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/g,
    ' '
  );
  return /\bPRIMARY\s+KEY(?:\s+(?:ASC|DESC))?(?:\s+ON\s+CONFLICT\s+\w+)?\s+AUTOINCREMENT\b/i.test(
    code
  );
}

function sqliteFacts(description: SqliteObjectDescription): TableFacts {
  const visible = description.columns.filter((column) => column.storage !== 'hidden');
  const keys = visible.filter((column) => column.primaryKeyPosition > 0);
  const generated = visible
    .filter((column) => column.storage.startsWith('generated'))
    .map((column) => column.name);
  return {
    copyColumns: visible.map((column) => ({
      name: column.name,
      type: column.type,
      writable: !column.storage.startsWith('generated'),
      key: column.primaryKeyPosition > 0
    })),
    columnNames: visible.map((column) => column.name),
    partitioned: false,
    engine: null,
    columns: visible.map((column) => ({
      name: column.name,
      type: column.type,
      nullable: !column.notNull,
      defaultExpression: column.defaultExpression ?? '',
      primaryKey: column.primaryKeyPosition > 0,
      unique: false,
      references: null,
      autoincrement:
        keys.length === 1 &&
        column.primaryKeyPosition > 0 &&
        declaresAutoincrement(description.sql ?? '')
    })),
    options: {
      strict: description.tableFacts?.strict ?? false,
      withoutRowid: description.tableFacts?.withoutRowid ?? false
    },
    generated
  };
}

/** The text in the first pair of brackets after the engine's name in `engineFull`, or empty. */
export function engineParametersOf(engine: string, engineFull: string): string {
  if (!engineFull.startsWith(`${engine}(`)) return '';
  let depth = 0;
  for (let i = engine.length; i < engineFull.length; i++) {
    const ch = engineFull[i];
    if (ch === '(') depth++;
    if (ch === ')') {
      depth--;
      if (depth === 0) return engineFull.slice(engine.length + 1, i);
    }
  }
  return '';
}

/** A type and its Null box: `Nullable(T)` is T with Null, inside a LowCardinality too. */
export function splitNullable(type: string): { type: string; nullable: boolean } {
  const plain = /^Nullable\((.*)\)$/s.exec(type);
  if (plain) return { type: plain[1] ?? type, nullable: true };
  const low = /^LowCardinality\(Nullable\((.*)\)\)$/s.exec(type);
  if (low) return { type: `LowCardinality(${low[1] ?? ''})`, nullable: true };
  return { type, nullable: false };
}

/**
 * The engine a copy takes. A Replicated engine's first two parameters are its Keeper path and its
 * replica, and a copy with the source's path fails with "replica already exists", so the copy
 * takes the plain engine and the rest of the parameters.
 */
export function plainEngineOf(
  engine: string,
  parameters: string
): { engine: string; engineParameters: string } {
  if (!engine.startsWith('Replicated')) return { engine, engineParameters: parameters };
  const rest = splitTopLevel(parameters).slice(2).join(', ');
  return { engine: engine.slice('Replicated'.length), engineParameters: rest };
}

/** The parts of a list at its top level: `'a', f(b, c)` is `'a'` and `f(b, c)`. */
function splitTopLevel(text: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let current = '';
  for (const ch of text) {
    if (quote !== null) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') parts.push(current.trim());
  return parts;
}

/** A codec as the column takes it: the text inside `CODEC(...)`. */
const codecText = (codec: string) => /^CODEC\((.*)\)$/s.exec(codec.trim())?.[1] ?? codec.trim();

function clickhouseFacts(description: ClickhouseObjectDescription): TableFacts {
  const keys = description.keys;
  return {
    // ClickHouse cannot update a key column, and MATERIALIZED and ALIAS take no value.
    copyColumns: description.columns.map((column) => ({
      name: column.name,
      type: column.type,
      writable: column.defaultKind !== 'MATERIALIZED' && column.defaultKind !== 'ALIAS',
      key: column.keys.includes('primary') || column.keys.includes('sorting')
    })),
    columnNames: description.columns.map((column) => column.name),
    partitioned: false,
    engine: description.engine,
    columns: description.columns.map((column) => {
      const kind = column.defaultKind;
      const known = kind === 'DEFAULT' || kind === 'MATERIALIZED' || kind === 'ALIAS';
      // The copy's Null box carries the Nullable: the type is the inner one.
      const { type, nullable } = splitNullable(column.type);
      return {
        name: column.name,
        type,
        nullable,
        defaultExpression: known ? column.defaultExpression : '',
        primaryKey: false,
        unique: false,
        references: null,
        defaultKind: known ? kind : 'DEFAULT',
        codec: codecText(column.codec),
        comment: column.comment
      };
    }),
    options: {
      ...plainEngineOf(
        description.engine,
        engineParametersOf(description.engine, description.engineFull)
      ),
      orderBy: keys.sorting,
      partitionBy: keys.partition,
      primaryKey: keys.primary !== keys.sorting ? keys.primary : '',
      comment: description.comment
    },
    generated: []
  };
}

/** Reads a table's facts from its tree description, which the tree may hold already. */
export async function readTableFacts(
  deps: Pick<AppDeps, 'trpc'>,
  connectionId: string,
  revision: number,
  table: TableTarget,
  kind: RelationKind = 'table'
): Promise<TableFacts> {
  if (table.providerId === 'postgresql') {
    const description = await bindFor(deps.trpc, postgresqlTreeDescriptionQuery).prefetch(
      connectionId,
      revision,
      {
        version: 1,
        providerId: 'postgresql',
        kind,
        database: table.database,
        schema: table.schema,
        name: table.table
      }
    );
    if (!isRelationDescription(description)) throw new Error(`${table.table} is not a table.`);
    return postgresqlFacts(description);
  }
  if (table.providerId === 'clickhouse') {
    const description = await bindFor(deps.trpc, clickhouseTreeDescriptionQuery).prefetch(
      connectionId,
      revision,
      {
        version: 1,
        providerId: 'clickhouse',
        kind: kind === 'foreign-table' ? 'table' : kind,
        database: table.database,
        name: table.table
      }
    );
    return clickhouseFacts(description);
  }
  const description = await bindFor(deps.trpc, sqliteTreeDescriptionQuery).prefetch(
    connectionId,
    revision,
    {
      version: 1,
      providerId: 'sqlite',
      kind: kind === 'view' ? 'view' : 'table',
      name: table.table
    }
  );
  return sqliteFacts(description);
}
