/**
 * The read-only sections of a PostgreSQL object's details, one set per kind. A long value wraps;
 * nothing is cut with no way to read it.
 *
 * The layout: a header with the kind's icon, the qualified name and one line of counts; the
 * sections under the house micro-label with their counts. The keys, the foreign keys and the other
 * constraints are one section with a kind column. An index shows its columns, its method and its
 * flags; its whole `CREATE INDEX` text is its title. The section, grid, facts, definition and
 * header parts are every SQL engine's (`../catalogDetails/detailsParts.tsx`).
 *
 * The columns are the one table every engine draws (`ColumnsSection`): Name, Type, Null, Default,
 * Attributes. The primary key, a one-column foreign key's target and a column the login may not
 * read are words in Attributes, where the other engines put theirs. The header keeps the facts no
 * section says (rows, sizes); each section keeps its own count. A relation's definition is the
 * window's Definition tab (`RelationDefinition`).
 */
import type { PostgresqlRowKind } from '@renderer/features/sidebar/rows/sidebar.rows';
import { Badge } from '@renderer/primitives/display/badge';
import { formatBytes, formatCount } from '@renderer/utils/formatters';
import type {
  PostgresqlColumn,
  PostgresqlIndex,
  PostgresqlRelationDescription,
  PostgresqlResourceDescription,
  PostgresqlRoutineDescription,
  PostgresqlSequenceDescription,
  PostgresqlTypeDescription
} from '@shared/providers/postgresql/postgresqlDescription';
import { mapIdentifier, nodeKey } from '@shared/providers/postgresql/postgresqlMapKey';
import type React from 'react';
import {
  CatalogDetailsHeader,
  Code,
  ColumnsSection,
  Definition,
  DefinitionSection,
  type DetailsColumn,
  Section as DetailsSection,
  Facts,
  Grid,
  plural
} from '../catalogDetails/detailsParts';

/**
 * A schema and a name as one text, each part bare when it is a plain lower-case name and quoted
 * otherwise, so a name with a dot reads one way (`"a.b".c`, not `a.b.c`).
 */
const qualified = (ref: { schema: string; name: string }) => nodeKey(ref.schema, ref.name);
/** Column names in a list, each quoted as `qualified` quotes a part. */
const columnList = (columns: readonly string[]) => columns.map(mapIdentifier).join(', ');
const yes = (value: boolean) => (value ? 'Yes' : 'No');

/** A section, its test ID PostgreSQL's (`postgresql-details-<id>`). */
const Section = ({
  testId,
  ...props
}: Omit<React.ComponentProps<typeof DetailsSection>, 'testId'> & { testId: string }) => (
  <DetailsSection {...props} testId={`postgresql-details-${testId}`} />
);

/**
 * The catalog's estimate and the size. The row count is `reltuples`, an
 * estimate, so it reads "about"; a table not analyzed yet has none. A view has no size.
 */
function statsOf(stats: PostgresqlRelationDescription['stats']): string[] {
  if (!stats) return [];
  const { estimatedRows: rows, totalBytes, indexBytes } = stats;
  return [
    rows === null ? '' : `about ${formatCount(rows)} ${rows === 1 ? 'row' : 'rows'}`,
    totalBytes === null ? '' : formatBytes(totalBytes),
    indexBytes === null || indexBytes === 0 ? '' : `indexes ${formatBytes(indexBytes)}`
  ];
}

/** One line of what the object holds, or nothing for a kind with no counts. */
function summaryOf(described: PostgresqlResourceDescription): string[] {
  switch (described.kind) {
    case 'sequence':
      return [described.dataType, described.cycle ? 'cycles' : ''].filter(Boolean);
    case 'function':
    case 'procedure':
      return [described.language, described.kind === 'function' ? described.volatility : ''].filter(
        Boolean
      );
    case 'type':
      return [
        described.typeKind === 'enum'
          ? plural(described.labels.length, 'label')
          : described.typeKind === 'composite'
            ? plural(described.fields.length, 'field')
            : `domain over ${described.baseType}`
      ];
    // The sections count their own columns, indexes and constraints.
    default:
      return statsOf(described.stats).filter(Boolean);
  }
}

/** The relation's facts that differ from a plain permanent table: one badge each. */
function relationBadges(described: PostgresqlRelationDescription): string[] {
  return [
    described.persistence !== 'permanent' ? described.persistence : '',
    described.partitioned ? 'partitioned' : '',
    described.partitionOf ? `partition of ${qualified(described.partitionOf)}` : '',
    described.inherits.length > 0 ? `inherits ${described.inherits.map(qualified).join(', ')}` : '',
    described.populated === false ? 'not populated' : ''
  ].filter(Boolean);
}

/**
 * The object's header: the kind's icon, the qualified name, and the summary line. It draws the
 * name alone while the description loads or when it cannot be read.
 */
export function DetailsHeader({
  name,
  kind,
  kindLabel,
  described
}: {
  name: string;
  kind: PostgresqlRowKind;
  kindLabel: string;
  described: PostgresqlResourceDescription | null;
}) {
  return (
    <CatalogDetailsHeader
      name={name}
      kind={kind}
      kindLabel={kindLabel}
      summary={described ? summaryOf(described) : []}
      badges={described && 'columns' in described ? relationBadges(described) : []}
      testId="postgresql-details-header"
    />
  );
}

/** A column in the shape every engine's table draws. */
function columnOf(
  column: PostgresqlColumn,
  isKey: boolean,
  references: string | undefined,
  knowsNull: boolean
): DetailsColumn {
  return {
    name: column.name,
    type: column.type,
    // A view's column always reads nullable in the catalog, which says nothing.
    nullable: knowsNull ? column.nullable : null,
    default: defaultOf(column),
    attributes: [
      isKey ? 'primary key' : '',
      references ? `foreign key → ${references}` : '',
      column.privileges.select ? '' : 'not readable by this login'
    ].filter(Boolean)
  };
}

function defaultOf(column: PostgresqlColumn): React.ReactNode {
  if (column.identity)
    return <span className="text-foreground-secondary">identity · {column.identity}</span>;
  if (column.generated) {
    return (
      <span className="text-foreground-secondary">
        generated · {column.generated}
        {column.default ? (
          <>
            {' '}
            <Code>{column.default}</Code>
          </>
        ) : null}
      </span>
    );
  }
  return column.default === null ? '' : <Code>{column.default}</Code>;
}

/** The index's method, from its definition (`USING btree`). */
const methodOf = (index: PostgresqlIndex) => /\bUSING\s+(\w+)/i.exec(index.definition)?.[1] ?? '';

/**
 * The index's key as its definition writes it, with an order or an expression, such as
 * `(customer_id, placed_at DESC)`; the column names when the definition has no such part.
 */
function keyOf(index: PostgresqlIndex): string {
  const using = /\bUSING\s+\w+\s*\(/i.exec(index.definition);
  if (using) {
    // The parenthesis after the method, balanced, so an expression such as `(lower(name))` stays
    // whole; a quoted name or a string literal can hold a parenthesis.
    const start = using.index + using[0].length - 1;
    let depth = 0;
    let quote: string | null = null;
    for (let i = start; i < index.definition.length; i++) {
      const ch = index.definition[i];
      if (quote !== null) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") quote = ch;
      else if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) return index.definition.slice(start, i + 1);
      }
    }
  }
  return `(${index.keyColumns.map((column) => (column === null ? 'expression' : mapIdentifier(column))).join(', ')})`;
}

function indexFlags(index: PostgresqlIndex): string[] {
  return [
    index.primary ? 'primary' : index.unique ? 'unique' : '',
    index.partial ? 'partial' : '',
    index.nullsNotDistinct ? 'nulls not distinct' : '',
    index.deferrable ? 'deferrable' : '',
    !index.valid || !index.ready ? 'invalid' : ''
  ].filter(Boolean);
}

/**
 * The flags as words in the Attributes column, as every engine's columns say theirs. An
 * invalid index keeps the warning colour: it is a state the reader has to act on.
 */
const Flags = ({ flags }: { flags: string[] }) => (
  <span className="text-foreground-secondary">
    {flags.map((flag, i) => (
      <span key={flag}>
        {i > 0 && ' · '}
        <span className={flag === 'invalid' ? 'text-warning' : undefined}>{flag}</span>
      </span>
    ))}
  </span>
);

interface ConstraintRow {
  kind: string;
  name: string;
  detail: React.ReactNode;
  flags: string[];
}

/** A constraint's flags as its catalog row says them: deferrable or deferred, not validated. */
const constraintFlags = (constraint: PostgresqlRelationDescription['constraints'][number]) =>
  [
    constraint.deferrable ? (constraint.initiallyDeferred ? 'deferred' : 'deferrable') : '',
    constraint.validated ? '' : 'not validated'
  ].filter(Boolean);

/**
 * The keys, the foreign keys and the other constraints, one list, each once by name. A key or a
 * foreign key takes its constraint row's flags, and a foreign key its actions (`ON DELETE CASCADE`),
 * so nothing `pg_get_constraintdef` says is lost.
 */
function constraintRows(described: PostgresqlRelationDescription): ConstraintRow[] {
  const rows: ConstraintRow[] = [];
  const seen = new Set<string>();
  const defined = new Map(described.constraints.map((c) => [c.name, c] as const));
  // The constraint row's flags when the catalog has it, else the key's own deferrable.
  const flagsOf = (name: string, own: string[], deferrable: boolean) => {
    const constraint = defined.get(name);
    if (constraint) return [...own, ...constraintFlags(constraint)];
    return deferrable ? [...own, 'deferrable'] : own;
  };
  const add = (row: ConstraintRow) => {
    if (seen.has(row.name)) return;
    seen.add(row.name);
    rows.push(row);
  };
  if (described.primaryKey) {
    add({
      kind: 'primary key',
      name: described.primaryKey.name,
      detail: <Code>({columnList(described.primaryKey.columns)})</Code>,
      flags: flagsOf(described.primaryKey.name, [], described.primaryKey.deferrable)
    });
  }
  for (const key of described.uniqueKeys) {
    add({
      kind: 'unique',
      name: key.name,
      detail: <Code>({columnList(key.columns)})</Code>,
      flags: flagsOf(
        key.name,
        [key.nullable ? 'nullable' : '', key.nullsNotDistinct ? 'nulls not distinct' : ''].filter(
          Boolean
        ),
        key.deferrable
      )
    });
  }
  for (const key of described.foreignKeys) {
    // What the definition says after `REFERENCES t(c)`: the actions and the match.
    const actions =
      /REFERENCES\s+.+?\([^)]*\)\s*(.*?)(?:\s+(?:NOT\s+)?DEFERRABLE.*|\s+NOT\s+VALID)?$/i
        .exec(defined.get(key.name)?.definition ?? '')?.[1]
        ?.trim() ?? '';
    add({
      kind: 'foreign key',
      name: key.name,
      detail: (
        <Code>
          ({columnList(key.columns)}) → {qualified(key.references)} (
          {columnList(key.references.columns)}){actions ? ` ${actions}` : ''}
        </Code>
      ),
      flags: flagsOf(key.name, [], key.deferrable)
    });
  }
  for (const constraint of described.constraints) {
    add({
      kind: constraint.type.replace('-', ' '),
      name: constraint.name,
      detail: <Code>{constraint.definition}</Code>,
      flags: constraintFlags(constraint)
    });
  }
  return rows;
}

function RelationSections({ described }: { described: PostgresqlRelationDescription }) {
  const keyColumns = new Set(described.primaryKey?.columns ?? []);
  const references = new Map<string, string>();
  for (const key of described.foreignKeys) {
    // A one-column key names its target on the column's row; a composite one shows in Constraints.
    if (key.columns.length === 1) references.set(key.columns[0]!, qualified(key.references));
  }
  const constraints = constraintRows(described);
  // An Attributes column with nothing in any row is left out.
  const indexFlagged = described.indexes.some((index) => indexFlags(index).length > 0);
  const constraintFlagged = constraints.some((row) => row.flags.length > 0);
  // A view and a foreign table hold no index or constraint: their sections show only with rows.
  const indexable = described.kind === 'table' || described.kind === 'materialized-view';
  const constrained = described.kind === 'table';
  return (
    <>
      <ColumnsSection
        testId="postgresql-details-columns"
        columns={described.columns.map((column) =>
          columnOf(
            column,
            keyColumns.has(column.name),
            references.get(column.name),
            described.kind === 'table' || described.kind === 'foreign-table'
          )
        )}
      />
      {(indexable || described.indexes.length > 0) && (
        <Section title="Indexes" count={described.indexes.length} testId="indexes">
          <Grid
            head={['Name', 'Columns', 'Method', ...(indexFlagged ? ['Attributes'] : [])]}
            titles={described.indexes.map((index) => index.definition)}
            rows={described.indexes.map((index) => [
              <span key="name" className="font-medium text-foreground">
                {index.name}
              </span>,
              <Code key="columns">
                {keyOf(index)}
                {index.includeColumns.length > 0
                  ? ` include (${columnList(index.includeColumns)})`
                  : ''}
              </Code>,
              <span key="method" className="text-foreground-secondary">
                {methodOf(index)}
              </span>,
              ...(indexFlagged ? [<Flags key="flags" flags={indexFlags(index)} />] : [])
            ])}
          />
        </Section>
      )}
      {(constrained || constraints.length > 0) && (
        <Section title="Constraints" count={constraints.length} testId="constraints">
          <Grid
            head={['Kind', 'Name', 'Definition', ...(constraintFlagged ? ['Attributes'] : [])]}
            rows={constraints.map((row) => [
              <span key="kind" className="text-foreground-secondary">
                {row.kind}
              </span>,
              <span key="name" className="font-medium text-foreground">
                {row.name}
              </span>,
              row.detail,
              ...(constraintFlagged ? [<Flags key="flags" flags={row.flags} />] : [])
            ])}
          />
        </Section>
      )}
    </>
  );
}

/**
 * A relation's definition for the Definition tab: a view's query, or nothing for a table,
 * whose CREATE text is the DDL section beside it.
 */
export function RelationDefinition({
  described,
  onCopy
}: {
  described: PostgresqlResourceDescription;
  onCopy?: (text: string, truncated: boolean) => void;
}) {
  if (!('columns' in described) || !described.definition) return null;
  return (
    <DefinitionSection
      definition={described.definition}
      testId="postgresql-details-definition"
      {...(onCopy ? { onCopy } : {})}
    />
  );
}

function SequenceSection({ described }: { described: PostgresqlSequenceDescription }) {
  return (
    <Section title="Settings" testId="settings">
      <Facts
        facts={[
          ['Type', <Code key="t">{described.dataType}</Code>],
          ['Start', <Code key="s">{described.start}</Code>],
          ['Increment', <Code key="i">{described.increment}</Code>],
          ['Minimum', <Code key="min">{described.min}</Code>],
          ['Maximum', <Code key="max">{described.max}</Code>],
          ['Cache', <Code key="c">{described.cache}</Code>],
          ['Cycle', yes(described.cycle)]
        ]}
      />
    </Section>
  );
}

function RoutineSections({ described }: { described: PostgresqlRoutineDescription }) {
  return (
    <>
      <Section title="Signature" testId="signature">
        <Facts
          facts={[
            ['Arguments', <Code key="a">{described.arguments || '(none)'}</Code>],
            ...(described.result === null
              ? []
              : [
                  ['Returns', <Code key="r">{described.result}</Code>] as [string, React.ReactNode]
                ]),
            ['Language', described.language],
            ['Volatility', described.volatility],
            ['Security definer', yes(described.securityDefiner)],
            ['Strict', yes(described.strict)]
          ]}
        />
      </Section>
      <Section title="Definition" testId="definition">
        <Definition definition={described.definition} />
      </Section>
    </>
  );
}

function TypeSections({ described }: { described: PostgresqlTypeDescription }) {
  if (described.typeKind === 'enum') {
    return (
      <Section title="Labels" count={described.labels.length} testId="labels">
        <ol className="m-0 flex list-none flex-wrap gap-1 p-0">
          {described.labels.map((label) => (
            <li key={label}>
              <Badge>{label}</Badge>
            </li>
          ))}
        </ol>
      </Section>
    );
  }
  if (described.typeKind === 'composite') {
    return (
      <Section title="Fields" count={described.fields.length} testId="fields">
        <Grid
          head={['Name', 'Type']}
          rows={described.fields.map((field) => [
            <span key="name" className="font-medium text-foreground">
              {field.name}
            </span>,
            <Code key="type">{field.type}</Code>
          ])}
        />
      </Section>
    );
  }
  return (
    <>
      <Section title="Domain" testId="domain">
        <Facts
          facts={[
            ['Base type', <Code key="b">{described.baseType}</Code>],
            [
              'Default',
              described.default === null ? '(none)' : <Code key="d">{described.default}</Code>
            ],
            ['Not null', yes(described.notNull)]
          ]}
        />
      </Section>
      <Section title="Constraints" count={described.constraints.length} testId="constraints">
        <Grid
          head={['Name', 'Definition']}
          rows={described.constraints.map((constraint) => [
            <span key="name" className="font-medium text-foreground">
              {constraint.name}
            </span>,
            <Code key="def">{constraint.definition}</Code>
          ])}
        />
      </Section>
    </>
  );
}

/** The sections of the description's kind. */
export function DetailsSections({ described }: { described: PostgresqlResourceDescription }) {
  switch (described.kind) {
    case 'sequence':
      return <SequenceSection described={described} />;
    case 'function':
    case 'procedure':
      return <RoutineSections described={described} />;
    case 'type':
      return <TypeSections described={described} />;
    default:
      return <RelationSections described={described} />;
  }
}
