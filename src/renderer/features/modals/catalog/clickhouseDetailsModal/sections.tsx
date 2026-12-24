/**
 * The read-only sections of a ClickHouse object's details. The parts are every SQL engine's
 * (`../catalogDetails/detailsParts.tsx`).
 *
 * The header: the kind's icon, the qualified name, the engine, the column count, and the rows and
 * the bytes on disk that `system.tables` keeps. Then the engine with its keys, the columns with
 * their type, default, codec and comment (a key column marks its keys on its row), the skip
 * indexes, the projections, a dictionary's state, where the rows flow, and the definition. A
 * section the login may not read shows its reason; a long value wraps.
 */
import type { CatalogRowKind } from '@renderer/features/sidebar/rows/sidebar.rows';
import { formatBytes, formatCount } from '@renderer/utils/formatters';
import type {
  ClickhouseColumnDescription,
  ClickhouseObjectDescription,
  ClickhouseSection
} from '@shared/providers/clickhouse/clickhouseCatalog';
import type React from 'react';
import {
  CatalogDetailsHeader,
  Code,
  ColumnsSection,
  DefinitionSection,
  Section as DetailsSection,
  Facts,
  Grid
} from '../catalogDetails/detailsParts';

const Section = ({
  testId,
  ...props
}: Omit<React.ComponentProps<typeof DetailsSection>, 'testId'> & { testId: string }) => (
  <DetailsSection {...props} testId={`clickhouse-details-${testId}`} />
);

/** A count or a size from the server's decimal text; undefined for none or a bad value. */
function numberOf(text: string | null): number | undefined {
  if (text === null || text === '') return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/** The rows and the bytes on disk, as `system.tables` keeps them for the engine. */
function sizeOf(described: ClickhouseObjectDescription): string[] {
  const rows = numberOf(described.totalRows);
  const bytes = numberOf(described.totalBytes);
  return [
    rows === undefined ? '' : `${formatCount(rows)} ${rows === 1 ? 'row' : 'rows'}`,
    bytes === undefined ? '' : formatBytes(bytes)
  ].filter(Boolean);
}

/**
 * The object's header: the name alone while the description loads or when it cannot be read.
 */
export function ClickhouseDetailsHeader({
  name,
  kind,
  kindLabel,
  described
}: {
  name: string;
  kind: CatalogRowKind;
  kindLabel: string;
  described: ClickhouseObjectDescription | null;
}) {
  return (
    <CatalogDetailsHeader
      name={name}
      kind={kind}
      kindLabel={kindLabel}
      // The Columns section counts its own columns.
      summary={described ? sizeOf(described) : []}
      // A table names its engine; a view's or a dictionary's engine is its kind.
      badges={described?.kind === 'table' && described.engine ? [described.engine] : []}
      testId="clickhouse-details-header"
    />
  );
}

const KEY_WORD = {
  primary: 'primary key',
  sorting: 'sorting key',
  partition: 'partition key',
  sampling: 'sampling key'
} as const;

/**
 * A column's Attributes as words: its keys, its codec and its comment. A column can hold up to
 * three keys, and the words read in one line and wrap.
 */
function attributesOf(column: ClickhouseColumnDescription): string[] {
  return [
    ...column.keys.map((key) => KEY_WORD[key]),
    column.codec ? column.codec : '',
    column.comment ? `comment: ${column.comment}` : ''
  ].filter(Boolean);
}

function defaultOf(column: ClickhouseColumnDescription): React.ReactNode {
  if (column.defaultKind === '') return '';
  return (
    <span className="text-foreground-secondary">
      {column.defaultKind}
      {column.defaultExpression ? (
        <>
          {' '}
          <Code>{column.defaultExpression}</Code>
        </>
      ) : null}
    </span>
  );
}

/** A section the login may read, or its reason. */
function Available<T>({
  section,
  children
}: {
  section: ClickhouseSection<T>;
  children: (rows: T[]) => React.ReactNode;
}) {
  if (section.state === 'unavailable') {
    return <p className="m-0 text-xs text-foreground-tertiary">Unavailable: {section.reason}</p>;
  }
  return <>{children(section.rows)}</>;
}

/** A flow list's names, and that it shows the first 100 only when the server has more. */
const flowList = (names: readonly string[], cut: boolean | undefined) =>
  cut ? `${names.join(', ')}, and more (the first 100 are shown)` : names.join(', ');

const countOf = <T,>(section: ClickhouseSection<T>) =>
  section.state === 'available' ? section.rows.length : undefined;

/** The sections of a ClickHouse object, by its kind. */
export function ClickhouseDetailsSections({
  described
}: {
  described: ClickhouseObjectDescription;
}) {
  const { keys } = described;
  const keyFacts: [string, React.ReactNode][] = [
    ['Engine', <Code key="engine">{described.engineFull || described.engine}</Code>],
    ...(
      [
        ['Sorting key', keys.sorting],
        ['Primary key', keys.primary],
        ['Partition key', keys.partition],
        ['Sampling key', keys.sampling]
      ] as const
    )
      .filter(([, value]) => value !== '')
      .map(([label, value]): [string, React.ReactNode] => [
        label,
        <Code key={label}>{value}</Code>
      ]),
    ...(described.comment ? [['Comment', described.comment] as [string, React.ReactNode]] : [])
  ];
  // A view and a dictionary hold no skip index or projection: their sections show only with rows.
  const stored = described.kind === 'table' || described.kind === 'materialized-view';
  return (
    <>
      <Section title="Engine" testId="engine">
        <Facts facts={keyFacts} />
      </Section>
      {/* ClickHouse says NULL in the type (Nullable(T)), so Null stays empty and the table
            drops the column. */}
      <ColumnsSection
        testId="clickhouse-details-columns"
        columns={described.columns.map((column) => ({
          name: column.name,
          type: column.type,
          nullable: null,
          default: defaultOf(column),
          attributes: attributesOf(column)
        }))}
      />
      {(stored || countOf(described.skipIndexes) !== 0) && (
        <Section title="Skip indexes" count={countOf(described.skipIndexes)} testId="skip-indexes">
          <Available section={described.skipIndexes}>
            {(rows) => (
              <Grid
                head={['Name', 'Type', 'Expression', 'Granularity']}
                rows={rows.map((index) => [
                  <span key="name" className="font-medium text-foreground">
                    {index.name}
                  </span>,
                  <span key="type" className="text-foreground-secondary">
                    {index.type}
                  </span>,
                  <Code key="expression">{index.expression}</Code>,
                  index.granularity
                ])}
              />
            )}
          </Available>
        </Section>
      )}
      {(stored || countOf(described.projections) !== 0) && (
        <Section title="Projections" count={countOf(described.projections)} testId="projections">
          <Available section={described.projections}>
            {(rows) => (
              <Grid
                head={['Name', 'Type', 'Query']}
                rows={rows.map((projection) => [
                  <span key="name" className="font-medium text-foreground">
                    {projection.name}
                  </span>,
                  <span key="type" className="text-foreground-secondary">
                    {projection.type}
                  </span>,
                  <Code key="query">{projection.query}</Code>
                ])}
              />
            )}
          </Available>
        </Section>
      )}
      {described.dictionary && (
        <Section title="Dictionary" testId="dictionary">
          <Available section={described.dictionary}>
            {(rows) => {
              const state = rows[0];
              if (!state) return <p className="m-0 text-xs text-foreground-tertiary">None</p>;
              const elements = numberOf(state.elementCount);
              const allocated = numberOf(state.bytesAllocated);
              return (
                <Facts
                  facts={[
                    ['Status', state.status],
                    ['Layout', <Code key="layout">{state.layout}</Code>],
                    ['Source', <Code key="source">{state.source}</Code>],
                    ['Elements', elements === undefined ? '' : formatCount(elements)],
                    ['Memory', allocated === undefined ? '' : formatBytes(allocated)],
                    ...(state.lastException
                      ? [['Last error', state.lastException] as [string, React.ReactNode]]
                      : [])
                  ]}
                />
              );
            }}
          </Available>
        </Section>
      )}
      {described.flow && (
        // Where the rows flow: a materialized view's sources and target, the
        // views that read a table.
        <Section title="Data flow" testId="flow">
          <Facts
            facts={[
              ...(described.flow.readsFrom.length > 0
                ? [
                    [
                      'Reads from',
                      flowList(described.flow.readsFrom, described.flow.readsFromCut)
                    ] as [string, React.ReactNode]
                  ]
                : []),
              // The target as the CREATE text names it; nothing when that text did not read.
              ...(described.flow.writesTo !== null || described.flow.ownInnerTable
                ? [
                    ['Writes to', described.flow.writesTo ?? 'Its own inner table'] as [
                      string,
                      React.ReactNode
                    ]
                  ]
                : []),
              ...(described.flow.readBy.length > 0
                ? [
                    ['Read by', flowList(described.flow.readBy, described.flow.readByCut)] as [
                      string,
                      React.ReactNode
                    ]
                  ]
                : [])
            ]}
          />
        </Section>
      )}
    </>
  );
}

/** The CREATE text, for the window's Definition tab. */
export function ClickhouseDefinition({
  described,
  onCopy
}: {
  described: ClickhouseObjectDescription;
  onCopy?: (text: string, truncated: boolean) => void;
}) {
  return (
    <DefinitionSection
      definition={{ state: 'available', ...described.definition }}
      testId="clickhouse-details-definition"
      {...(onCopy ? { onCopy } : {})}
    />
  );
}
