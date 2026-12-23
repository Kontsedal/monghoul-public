/**
 * The read-only sections of a SQLite object's details, on every engine's parts
 * (`../catalogDetails/detailsParts.tsx`): the header (icon, quoted name, column count, a table's
 * virtual, WITHOUT ROWID and STRICT facts), then an index's or trigger's table and key, or the
 * columns, indexes, foreign keys, triggers and stored CREATE text. In the shared `ColumnsTable`,
 * Null says "no" for a NOT NULL column, and says nothing for a primary key column without NOT NULL,
 * because SQLite's flag alone does not decide it (an INTEGER PRIMARY KEY never holds NULL). A
 * table's or view's CREATE text is the Definition tab (`SqliteDefinition`).
 */
import type { CatalogRowKind } from '@renderer/features/sidebar/rows/sidebar.rows';
import type {
  SqliteColumnDescription,
  SqliteIndexDescription,
  SqliteObjectDescription
} from '@shared/providers/sqlite/sqliteCatalog';
import type React from 'react';
import {
  CatalogDetailsHeader,
  Code,
  ColumnsSection,
  DefinitionSection,
  Section as DetailsSection,
  Facts,
  Grid,
  plural
} from '../catalogDetails/detailsParts';

const Section = ({
  testId,
  ...props
}: Omit<React.ComponentProps<typeof DetailsSection>, 'testId'> & { testId: string }) => (
  <DetailsSection {...props} testId={`sqlite-details-${testId}`} />
);

/** A table's facts as badges: virtual, WITHOUT ROWID, STRICT. */
function badgesOf(described: SqliteObjectDescription): string[] {
  const facts = described.tableFacts;
  if (!facts) return [];
  return [
    ...(facts.tableType === 'virtual' ? ['virtual'] : []),
    ...(facts.withoutRowid ? ['WITHOUT ROWID'] : []),
    ...(facts.strict ? ['STRICT'] : [])
  ];
}

/**
 * The header's count: an index's key columns. A table's or a view's column count is the Columns
 * section's own, and a trigger has none.
 */
function summaryOf(described: SqliteObjectDescription): string[] {
  if (described.kind !== 'index') return [];
  return [plural(described.columns.length, 'key column')];
}

/** Whether the object has the Structure and Definition tabs: a table or a view. */
export const hasSqliteTabs = (described: SqliteObjectDescription) =>
  described.kind !== 'index' && described.kind !== 'trigger';

/** The object's header: the name alone while the description loads or when it cannot be read. */
export function SqliteDetailsHeader({
  name,
  kind,
  kindLabel,
  described
}: {
  name: string;
  kind: CatalogRowKind;
  kindLabel: string;
  described: SqliteObjectDescription | null;
}) {
  return (
    <CatalogDetailsHeader
      name={name}
      kind={kind}
      kindLabel={kindLabel}
      summary={described ? summaryOf(described) : []}
      badges={described ? badgesOf(described) : []}
      testId="sqlite-details-header"
    />
  );
}

const STORAGE_WORD: Record<SqliteColumnDescription['storage'], string> = {
  normal: '',
  hidden: 'hidden',
  'generated-virtual': 'generated, virtual',
  'generated-stored': 'generated, stored'
};

/** A column's Attributes: its place in the primary key, its storage. */
function attributesOf(column: SqliteColumnDescription, keyColumns: number): string[] {
  return [
    column.primaryKeyPosition > 0
      ? keyColumns > 1
        ? `primary key, part ${column.primaryKeyPosition}`
        : 'primary key'
      : '',
    STORAGE_WORD[column.storage]
  ].filter(Boolean);
}

const ORIGIN_WORD: Record<SqliteIndexDescription['origin'], string> = {
  create: 'CREATE INDEX',
  unique: 'UNIQUE constraint',
  'primary-key': 'PRIMARY KEY'
};

/** An index's key columns: an expression column has no name. */
const keyOf = (index: SqliteIndexDescription) =>
  index.columns
    .map((column) => `${column.name ?? '(expression)'}${column.descending ? ' DESC' : ''}`)
    .join(', ');

/** The sections of a SQLite object, by its kind. */
export function SqliteDetailsSections({ described }: { described: SqliteObjectDescription }) {
  const facts = described.tableFacts;
  const ownTable = described.kind === 'index' || described.kind === 'trigger';
  return (
    <>
      {ownTable && (
        <Section title={described.kind === 'index' ? 'Index' : 'Trigger'} testId="facts">
          <Facts
            facts={[
              ['Table', <Code key="table">{described.table}</Code>],
              ...(described.kind === 'index'
                ? [
                    [
                      'Key',
                      <Code key="key">
                        {described.columns.map((column) => column.name).join(', ')}
                      </Code>
                    ] as [string, React.ReactNode]
                  ]
                : [])
            ]}
          />
        </Section>
      )}
      {!ownTable && (
        <ColumnsSection
          testId="sqlite-details-columns"
          columns={described.columns.map((column) => ({
            name: column.name,
            type: column.type,
            // A view's column is never NOT NULL in the file, which says nothing.
            nullable:
              described.kind === 'view'
                ? null
                : column.notNull
                  ? false
                  : column.primaryKeyPosition > 0
                    ? null
                    : true,
            default: column.defaultExpression ? (
              <Code key="default">{column.defaultExpression}</Code>
            ) : (
              ''
            ),
            attributes: attributesOf(
              column,
              described.columns.filter((c) => c.primaryKeyPosition > 0).length
            )
          }))}
        />
      )}
      {facts && (
        <Section title="Indexes" count={facts.indexes.length} testId="indexes">
          <Grid
            head={['Name', 'Key', 'Unique', 'From']}
            rows={facts.indexes.map((index) => [
              <span key="name" className="font-medium text-foreground">
                {index.name}
                {index.partial ? ' (partial)' : ''}
              </span>,
              <Code key="key">{keyOf(index)}</Code>,
              index.unique ? 'yes' : '',
              <span key="origin" className="text-foreground-secondary">
                {ORIGIN_WORD[index.origin]}
              </span>
            ])}
          />
        </Section>
      )}
      {facts && (
        <Section title="Foreign keys" count={facts.foreignKeys.length} testId="foreign-keys">
          <Grid
            head={['Columns', 'References', 'On update', 'On delete']}
            rows={facts.foreignKeys.map((key) => [
              <Code key="from">{key.from.join(', ')}</Code>,
              <Code key="to">
                {`${key.table}${key.to.every((name) => name === null) ? '' : ` (${key.to.map((name) => name ?? '?').join(', ')})`}`}
              </Code>,
              key.onUpdate,
              key.onDelete
            ])}
          />
        </Section>
      )}
      {facts && facts.triggers.length > 0 && (
        <Section title="Triggers" count={facts.triggers.length} testId="triggers">
          <p className="m-0 text-xs break-words">{facts.triggers.join(', ')}</p>
        </Section>
      )}
      {/* A table's or a view's definition is its own tab. */}
      {!hasSqliteTabs(described) && <SqliteDefinition described={described} />}
    </>
  );
}

/** The CREATE text the file keeps, or why there is none. */
export function SqliteDefinition({
  described,
  onCopy
}: {
  described: SqliteObjectDescription;
  onCopy?: (text: string, truncated: boolean) => void;
}) {
  if (described.sql === null) {
    return (
      <Section title="Definition" testId="definition">
        <p className="m-0 text-xs text-foreground-tertiary">
          SQLite made this index for a constraint; the file keeps no CREATE text for it.
        </p>
      </Section>
    );
  }
  return (
    <DefinitionSection
      definition={{ state: 'available', text: described.sql, truncated: false }}
      testId="sqlite-details-definition"
      tall={hasSqliteTabs(described)}
      {...(onCopy ? { onCopy } : {})}
    />
  );
}
