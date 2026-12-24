/**
 * The parts of a SQL object's details window that every engine draws: a section under the
 * house micro-label with its count, a grid of rows that wrap, label and value pairs, a
 * definition, and the header with the kind's icon, the qualified name and one line of counts.
 * PostgreSQL's sections (`postgresqlDetailsModal`) and ClickHouse's (`clickhouseDetailsModal`)
 * are built from them.
 */
import { renderCatalogIcon } from '@renderer/features/sidebar/rows/sidebar.catalogIcons';
import type { CatalogRowKind } from '@renderer/features/sidebar/rows/sidebar.rows';
import { Badge } from '@renderer/primitives/display/badge';
import { Button } from '@renderer/primitives/form/button';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { TypeBadge } from '@renderer/results/values/extendedJSONDisplay';
import type React from 'react';
import { createContext, useContext } from 'react';
import { MdContentCopy } from 'react-icons/md';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function Section({
  title,
  count,
  action,
  children,
  testId
}: {
  title: string;
  /** Drawn beside the title, as the sidebar's section headers draw theirs. */
  count?: number | string;
  /** A control at the end of the head, such as the definition's Copy. */
  action?: React.ReactNode;
  children: React.ReactNode;
  testId: string;
}) {
  return (
    <section className="flex flex-col gap-1.5" data-testid={testId}>
      <div className="flex items-center gap-2">
        <h3 className="m-0 flex items-baseline gap-1.5 text-10 font-mono uppercase text-foreground-secondary">
          {title}
          {count !== undefined && <span className="text-foreground-tertiary">{count}</span>}
        </h3>
        {action && (
          <>
            <span className="flex-1" />
            {action}
          </>
        )}
      </div>
      {children}
    </section>
  );
}

/** A table of rows, each cell wrapping; `titles` gives a row its whole text on hover. */
export function Grid({
  head,
  rows,
  titles
}: {
  head: string[];
  rows: React.ReactNode[][];
  titles?: (string | undefined)[];
}) {
  if (rows.length === 0) return <p className="m-0 text-xs text-foreground-tertiary">None</p>;
  return (
    <div className="overflow-x-auto rounded-md border border-[var(--color-border)] bg-background">
      <table className="w-full text-xs border-collapse">
        <thead className="bg-background-tertiary">
          <tr className="text-left text-foreground-secondary">
            {head.map((cell) => (
              <th
                key={cell}
                className="px-2 py-1.5 font-medium border-b border-[var(--color-border)]"
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">
          {rows.map((row, i) => (
            <tr key={i} className="align-top hover:bg-hover" title={titles?.[i]}>
              {row.map((cell, j) => (
                <td key={j} className="px-2 py-1 break-words whitespace-pre-wrap">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Label and value pairs. `wideLabels` gives every list one label column, so the values of
 * several lists in one window start at one x (the Redis server info window).
 */
export function Facts({
  facts,
  wideLabels = false
}: {
  facts: [string, React.ReactNode][];
  wideLabels?: boolean;
}) {
  return (
    <dl
      className={`m-0 grid gap-x-4 gap-y-1 text-xs rounded-md border border-[var(--color-border)] bg-background px-2.5 py-2 ${
        wideLabels ? 'grid-cols-[minmax(0,14rem)_1fr]' : 'grid-cols-[max-content_1fr]'
      }`}
    >
      {facts.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-foreground-tertiary">{label}</dt>
          <dd className="m-0 break-words whitespace-pre-wrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export const Code = ({ children }: { children: React.ReactNode }) => (
  <span className="font-mono break-words">{children}</span>
);

/** A definition's text, or why it cannot be read. */
export type DetailsDefinition =
  | { state: 'available'; text: string; truncated: boolean }
  | { state: 'unavailable'; reason: string };

export function Definition({
  definition,
  tall = false
}: {
  definition: DetailsDefinition;
  /** On the Definition tab the text takes its whole height; the pane scrolls. */
  tall?: boolean;
}) {
  if (definition.state === 'unavailable') {
    return <p className="m-0 text-xs text-foreground-tertiary">Unavailable: {definition.reason}</p>;
  }
  return (
    <>
      <pre
        className={`m-0 ${tall ? '' : 'max-h-64 '}overflow-auto rounded border border-[var(--color-border)] p-2 text-11 font-mono whitespace-pre-wrap break-words`}
        style={{ backgroundColor: 'var(--color-background-tertiary)' }}
      >
        {definition.text}
      </pre>
      {definition.truncated && (
        <p className="m-0 text-xs text-foreground-tertiary">
          The definition is longer than 1 MiB; the first 1 MiB shows.
        </p>
      )}
    </>
  );
}

/**
 * A qualified name as the header shows it: a quoted part that is a plain lower-case name
 * loses its quotes, so `"sales"."orders"` reads `sales.orders`. Any other part keeps its quotes:
 * an upper-case letter, a space, a dot or a doubled quote. The rule is PostgreSQL's case folding,
 * the strictest of the three engines, so ClickHouse's and SQLite's names lose no quote they need
 * (some keep quotes they could drop). A keyword such as `"order"` loses its quotes here; the
 * header is for reading, and Copy qualified name still copies the quoted text.
 */
export function displayName(name: string): string {
  return name.replace(/"((?:[^"]|"")*)"|`((?:[^`]|``)*)`/g, (whole, double, back) => {
    const inner = (double ?? back) as string;
    return /^[a-z_][a-z0-9_]*$/.test(inner) ? inner : whole;
  });
}

/**
 * The object's header: the kind's icon, the qualified name, the kind and the summary line, then
 * the badges. The engine gives the summary and the badges; while the description loads or when it
 * cannot be read, both are empty and the name shows alone.
 */
export function CatalogDetailsHeader({
  name,
  kind,
  kindLabel,
  summary,
  badges,
  testId
}: {
  name: string;
  kind: CatalogRowKind;
  kindLabel: string;
  summary: string[];
  badges: string[];
  testId: string;
}) {
  return (
    <header
      className="flex items-start gap-2.5 rounded-md border border-[var(--color-border)] bg-background-tertiary px-3 py-2.5"
      data-testid={testId}
    >
      <span className="mt-0.5 shrink-0" aria-hidden="true">
        {renderCatalogIcon(kind, 'var(--color-foreground-secondary)')}
      </span>
      <div className="flex min-w-0 flex-col gap-1">
        <p className="m-0 break-all font-mono text-sm font-medium text-foreground" title={name}>
          {displayName(name)}
        </p>
        <p className="m-0 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-foreground-secondary">
          <span>{kindLabel}</span>
          {summary.map((part) => (
            <span key={part} className="flex items-center gap-1.5">
              <span aria-hidden="true" className="text-foreground-tertiary">
                ·
              </span>
              {part}
            </span>
          ))}
          {badges.map((badge) => (
            <Badge key={badge}>{badge}</Badge>
          ))}
        </p>
      </div>
    </header>
  );
}

/**
 * A definition as the Definition tab shows it: the section, the text at its full height, and Copy
 * in the head when the text is available.
 */
export function DefinitionSection({
  definition,
  testId,
  onCopy,
  tall = true
}: {
  definition: DetailsDefinition;
  testId: string;
  onCopy?: (text: string, truncated: boolean) => void;
  tall?: boolean;
}) {
  return (
    <Section
      title="Definition"
      testId={testId}
      action={
        onCopy && definition.state === 'available' ? (
          <Button
            size="2xs"
            variant="ghost"
            onClick={() => onCopy(definition.text, definition.truncated)}
            data-testid={`${testId}-copy`}
          >
            <MdContentCopy size={11} />
            Copy
          </Button>
        ) : undefined
      }
    >
      <Definition definition={definition} tall={tall} />
    </Section>
  );
}

/**
 * The column search: the frame holds the text, the Columns section draws the box and the
 * table reads it. An empty text lists every column.
 */
export const ColumnFilterContext = createContext<{
  filter: string;
  setFilter: (text: string) => void;
}>({ filter: '', setFilter: () => {} });

/** The column search shows from this many columns: a short table reads at a glance. */
const SEARCH_FROM = 8;

/**
 * One column as every engine's table shows it. Every engine names the same facts with the same
 * words, so a reader learns the window once.
 */
export interface DetailsColumn {
  name: string;
  type: string;
  /** Whether the column takes NULL; `null` when the engine does not say. */
  nullable: boolean | null;
  default: React.ReactNode;
  /** Plain words: keys, a reference, storage, a codec, a comment, a missing read privilege. */
  attributes: string[];
}

/**
 * The type palette's name for a SQL type word, so the column's type takes the colour a value of
 * that type takes in the result views (`TypeBadge`, `theme/mongoTypes.ts`). An unknown word is
 * grey. Each engine's words: PostgreSQL's (`timestamp with time zone`, `integer[]`), SQLite's
 * (`INTEGER`, `TEXT`) and ClickHouse's (`Nullable(UInt64)`, `Array(String)`).
 */
export function sqlColorType(type: string): string {
  let t = type.trim().toLowerCase();
  const wrapped = /^(?:nullable|lowcardinality)\((.*)\)$/.exec(t);
  if (wrapped?.[1]) t = wrapped[1];
  if (t.endsWith('[]') || t.startsWith('array(') || t.startsWith('_')) return 'array';
  if (t.includes('bool')) return 'boolean';
  if (t.includes('uuid')) return 'uuid';
  if (/json|^map\(|^tuple\(|^nested\(|hstore|^object/.test(t)) return 'object';
  if (/^(u?int(64|128|256)|bigint|bigserial|int8)\b/.test(t)) return 'long';
  if (
    /^(u?int(8|16|32)?|integer|smallint|tinyint|mediumint|serial|smallserial|int2|int4)\b/.test(t)
  )
    return 'int32';
  if (/numeric|decimal|money/.test(t)) return 'decimal128';
  if (/real|float|double/.test(t)) return 'double';
  if (/interval/.test(t)) return 'interval';
  if (/timestamp|date|time/.test(t)) return 'date';
  if (/bytea|blob|binary|bytes/.test(t)) return 'binary';
  if (/char|text|string|enum|clob|name|ipv[46]/.test(t)) return 'string';
  return 'null';
}

/**
 * One attribute: a key as an amber pill, a foreign key as a blue one, another word as a grey one;
 * a comment and a missing read privilege as plain words, since they are sentences, not marks.
 */
function Attribute({ text }: { text: string }) {
  if (text.startsWith('comment:') || text.startsWith('not readable')) {
    return <span className="text-foreground-secondary">{text}</span>;
  }
  const tone = text.startsWith('foreign key')
    ? 'var(--color-info)'
    : /\bkey\b/.test(text)
      ? 'var(--color-warning)'
      : 'var(--color-foreground-secondary)';
  return (
    <span
      className={`inline-flex items-center rounded px-1.5 py-px text-10 whitespace-nowrap ${
        /^codec\(/i.test(text) ? 'font-mono' : ''
      }`}
      // An edge in the tone, no fill: a fill of the text's own hue lowers its contrast
      // (`.wiki/guides/ui-guide.md`, principle 2).
      style={{ color: tone, border: `1px solid color-mix(in srgb, ${tone} 45%, transparent)` }}
    >
      {text}
    </span>
  );
}

/**
 * The Columns section of every engine: the column table, and from `SEARCH_FROM` columns a
 * search in the section's head. While it filters, the count says "12 of 84".
 * Escape in a filled search clears it before it would close the window.
 */
export function ColumnsSection({ columns, testId }: { columns: DetailsColumn[]; testId: string }) {
  const { filter, setFilter } = useContext(ColumnFilterContext);
  const searchable = columns.length >= SEARCH_FROM;
  const filtering = searchable && filter.trim() !== '';
  return (
    <Section
      title="Columns"
      count={filtering ? `${columnMatches(columns, filter)} of ${columns.length}` : columns.length}
      testId={testId}
      action={
        searchable ? (
          <SearchInput
            aria-label="Find a column"
            placeholder="Find a column by name or type"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onClear={() => setFilter('')}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || filter === '') return;
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              setFilter('');
            }}
            searchSize="xs"
            wrapperClassName="w-[240px]"
            data-testid={`${testId}-search`}
          />
        ) : undefined
      }
    >
      <ColumnsTable columns={columns} />
    </Section>
  );
}

/** The number of columns the search finds, for "12 of 84". */
function columnMatches(columns: readonly { name: string; type: string }[], filter: string) {
  const text = filter.trim().toLowerCase();
  if (text === '') return columns.length;
  return columns.filter(
    (column) => column.name.toLowerCase().includes(text) || column.type.toLowerCase().includes(text)
  ).length;
}

/**
 * The columns: Name, Type, Null, Default, Attributes. A column with nothing in any row is left out,
 * so no column of the table is empty. The search narrows the rows by name or type.
 */
function ColumnsTable({ columns }: { columns: DetailsColumn[] }) {
  const filter = useContext(ColumnFilterContext).filter.trim().toLowerCase();
  const shown =
    filter === ''
      ? columns
      : columns.filter(
          (column) =>
            column.name.toLowerCase().includes(filter) || column.type.toLowerCase().includes(filter)
        );
  if (columns.length > 0 && shown.length === 0) {
    return <p className="m-0 text-xs text-foreground-tertiary">No column matches the search.</p>;
  }
  const hasNull = columns.some((column) => column.nullable !== null);
  const hasDefault = columns.some((column) => column.default !== '' && column.default != null);
  const hasAttributes = columns.some((column) => column.attributes.length > 0);
  return (
    <Grid
      head={[
        'Name',
        'Type',
        ...(hasNull ? ['Null'] : []),
        ...(hasDefault ? ['Default'] : []),
        ...(hasAttributes ? ['Attributes'] : [])
      ]}
      rows={shown.map((column) => [
        <span key="name" className="font-medium text-foreground">
          {column.name}
        </span>,
        column.type ? (
          <TypeBadge key="type" type={column.type} colorType={sqlColorType(column.type)} compact />
        ) : (
          ''
        ),
        ...(hasNull
          ? [
              <span key="null" className="text-foreground-secondary">
                {column.nullable === null ? '' : column.nullable ? 'yes' : 'no'}
              </span>
            ]
          : []),
        ...(hasDefault ? [column.default ?? ''] : []),
        ...(hasAttributes
          ? [
              <span key="attributes" className="inline-flex flex-wrap items-center gap-1">
                {column.attributes.map((attribute) => (
                  <Attribute key={attribute} text={attribute} />
                ))}
              </span>
            ]
          : [])
      ])}
    />
  );
}
