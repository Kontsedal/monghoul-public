/**
 * The CREATE text of a PostgreSQL relation, built from catalog facts. The
 * sidecar reads the facts (`postgresqlDdlReads.ts`); this builds the text with no server, so a
 * test can check each rule. Every name is quoted, and every literal and expression comes from
 * the server as text (`quote_literal`, `pg_get_expr`, `pg_get_constraintdef`, `pg_get_indexdef`,
 * `pg_get_viewdef`), so the builder never escapes a value itself. The text is not `pg_dump`'s:
 * the header names what it leaves out.
 */
import { quoteIdentifier } from './postgresqlDescription';

export interface PostgresqlDdlColumn {
  name: string;
  /** `format_type`. */
  type: string;
  notNull: boolean;
  /** `attislocal`: an inherited column comes from its parent. */
  local: boolean;
  identity: 'always' | 'by-default' | null;
  /** A stored or virtual generated column; its expression is `expression`. */
  generated: 'stored' | 'virtual' | null;
  /** The default, or the generated expression: `pg_get_expr` text. */
  expression: string | null;
  /** A collation other than the type's, qualified and quoted by the server. */
  collation: string | null;
  /** `quote_literal` of the comment. */
  comment: string | null;
}

interface PostgresqlDdlConstraint {
  name: string;
  /** `pg_get_constraintdef`, which ends in `NOT VALID` for one not validated. */
  definition: string;
  validated: boolean;
}

interface PostgresqlDdlIndex {
  name: string;
  /** `pg_get_indexdef`. */
  definition: string;
  invalid: boolean;
  comment: string | null;
}

export interface PostgresqlDdlFacts {
  kind: 'table' | 'view' | 'materialized-view' | 'foreign-table';
  schema: string;
  name: string;
  persistence: 'permanent' | 'unlogged' | 'temporary';
  /** `pg_get_partkeydef` of a partitioned table. */
  partitionKey: string | null;
  /** A partition's parent, qualified and quoted by the server, and its bound. */
  partitionOf: { parent: string; bound: string } | null;
  /** The parents of an inheriting table, qualified and quoted by the server. */
  inherits: string[];
  /** `reloptions`, joined. */
  options: string | null;
  columns: PostgresqlDdlColumn[];
  constraints: PostgresqlDdlConstraint[];
  /** The indexes no constraint owns. */
  indexes: PostgresqlDdlIndex[];
  comment: string | null;
  /** A view's or a materialized view's `pg_get_viewdef`. */
  definition: string | null;
  /** A materialized view holds rows. */
  populated: boolean | null;
  /** A foreign table's server and `name 'value'` options. */
  foreign: { server: string; options: string | null } | null;
}

/** What the text leaves out, for the header and the modal. */
const DDL_LEFT_OUT = [
  'the owner',
  'grants',
  'triggers',
  'row-level security and its policies',
  'the sequences that defaults use',
  'identity sequence options',
  'the tablespace and the access method',
  'storage and statistics settings'
] as const;

export const DDL_HEADER = `-- Built from the catalog by Monghoul. Not included: ${DDL_LEFT_OUT.join(', ')}.`;

const KEYWORDS: Record<PostgresqlDdlFacts['kind'], string> = {
  table: 'TABLE',
  view: 'VIEW',
  'materialized-view': 'MATERIALIZED VIEW',
  'foreign-table': 'FOREIGN TABLE'
};

function columnLine(column: PostgresqlDdlColumn): string {
  const parts = [`${quoteIdentifier(column.name)} ${column.type}`];
  if (column.collation) parts.push(`COLLATE ${column.collation}`);
  if (column.identity) {
    parts.push(`GENERATED ${column.identity === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`);
  } else if (column.generated && column.expression !== null) {
    parts.push(
      `GENERATED ALWAYS AS (${column.expression})${column.generated === 'stored' ? ' STORED' : ''}`
    );
  } else if (column.expression !== null) {
    parts.push(`DEFAULT ${column.expression}`);
  }
  if (column.notNull) parts.push('NOT NULL');
  return parts.join(' ');
}

/** `UNLOGGED ` or `TEMPORARY ` before TABLE, or nothing. */
const persistenceOf = (facts: PostgresqlDdlFacts) =>
  facts.persistence === 'unlogged'
    ? 'UNLOGGED '
    : facts.persistence === 'temporary'
      ? 'TEMPORARY '
      : '';

/** The view's SELECT with no `;` at its end. */
const bodyOf = (definition: string | null) => (definition ?? '').trim().replace(/;\s*$/, '');

/** The CREATE text of a relation: its statements, each ending in `;`, after the header. */
export function buildPostgresqlDdl(facts: PostgresqlDdlFacts): string {
  const target =
    facts.persistence === 'temporary'
      ? quoteIdentifier(facts.name)
      : `${quoteIdentifier(facts.schema)}.${quoteIdentifier(facts.name)}`;
  const statements: string[] = [];
  if (facts.kind === 'view' || facts.kind === 'materialized-view') {
    const body = bodyOf(facts.definition);
    const head =
      facts.kind === 'view'
        ? `CREATE OR REPLACE ${facts.persistence === 'temporary' ? 'TEMPORARY ' : ''}VIEW ${target}${
            facts.options ? ` WITH (${facts.options})` : ''
          }`
        : `CREATE MATERIALIZED VIEW ${target}${facts.options ? ` WITH (${facts.options})` : ''}`;
    statements.push(
      facts.kind === 'view'
        ? `${head} AS\n${body};`
        : `${head} AS\n${body}\nWITH ${facts.populated === false ? 'NO ' : ''}DATA;`
    );
  } else if (facts.partitionOf) {
    // A foreign partition names its server, and a partition keeps its persistence and options.
    const tail = [
      facts.partitionKey ? `PARTITION BY ${facts.partitionKey}` : '',
      facts.foreign ? `SERVER ${quoteIdentifier(facts.foreign.server)}` : '',
      facts.foreign?.options ? `OPTIONS (${facts.foreign.options})` : '',
      facts.options ? `WITH (${facts.options})` : ''
    ].filter(Boolean);
    statements.push(
      `CREATE ${persistenceOf(facts)}${KEYWORDS[facts.kind]} ${target} PARTITION OF ${
        facts.partitionOf.parent
      }\n  ${facts.partitionOf.bound}${tail.map((line) => `\n${line}`).join('')};`
    );
  } else {
    const lines = [
      ...facts.columns.filter((column) => column.local).map(columnLine),
      ...facts.constraints
        .filter((constraint) => constraint.validated)
        .map(
          (constraint) => `CONSTRAINT ${quoteIdentifier(constraint.name)} ${constraint.definition}`
        )
    ];
    const prefix = persistenceOf(facts);
    const body = lines.length > 0 ? ` (\n  ${lines.join(',\n  ')}\n)` : ' ()';
    const tail = [
      facts.inherits.length > 0 ? `INHERITS (${facts.inherits.join(', ')})` : '',
      facts.partitionKey ? `PARTITION BY ${facts.partitionKey}` : '',
      facts.foreign
        ? `SERVER ${quoteIdentifier(facts.foreign.server)}${
            facts.foreign.options ? `\nOPTIONS (${facts.foreign.options})` : ''
          }`
        : '',
      facts.options ? `WITH (${facts.options})` : ''
    ].filter(Boolean);
    statements.push(
      `CREATE ${prefix}${KEYWORDS[facts.kind]} ${target}${body}${tail.length > 0 ? `\n${tail.join('\n')}` : ''};`
    );
  }
  // CREATE TABLE takes no NOT VALID constraint, and PARTITION OF lists no constraint: they come
  // after, as the server prints them.
  for (const constraint of facts.constraints) {
    if (constraint.validated && !facts.partitionOf) continue;
    statements.push(
      `ALTER TABLE ${target} ADD CONSTRAINT ${quoteIdentifier(constraint.name)} ${constraint.definition};`
    );
  }
  for (const index of facts.indexes) {
    statements.push(`${index.invalid ? '-- An INVALID index:\n' : ''}${index.definition};`);
  }
  if (facts.comment !== null) {
    statements.push(`COMMENT ON ${KEYWORDS[facts.kind]} ${target} IS ${facts.comment};`);
  }
  for (const column of facts.columns) {
    if (column.comment === null) continue;
    statements.push(
      `COMMENT ON COLUMN ${target}.${quoteIdentifier(column.name)} IS ${column.comment};`
    );
  }
  for (const index of facts.indexes) {
    if (index.comment === null) continue;
    statements.push(
      `COMMENT ON INDEX ${quoteIdentifier(facts.schema)}.${quoteIdentifier(index.name)} IS ${index.comment};`
    );
  }
  return [DDL_HEADER, ...statements].join('\n\n');
}
