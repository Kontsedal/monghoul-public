/**
 * A peeked document as a tree, so a user can reach deep values. A document or an array opens and
 * closes in place, and shows a short preview of what it holds while it is closed.
 *
 * A value the map calls a reference carries the same link as a result's, at any depth: the path is
 * written as the result tree writes it (`items[2].productId`), and `referencePath` turns it into
 * the map's (`items.productId`). The link reads the peek's own `ReferenceLinksContext`, so it
 * opens the next peek rather than a new one over the result. A SQL row links by its columns
 * only: the link sits on the column's own row, also when a JSON column opens as a tree. A
 * ClickHouse value of bytes that are not UTF-8 is the grid's bytes cell: hex with a badge.
 * The row as the server sent it decides a bytes cell, never the shape of a value: a JSON column
 * that holds `{"kind":"bytes"}` is a JSON object.
 *
 * A plain nested list with disclosure buttons, not an ARIA tree: an ARIA tree owns the arrow keys,
 * and a list of buttons is complete with Tab, Enter and Space.
 */
import { sqlCellTitle, sqlTypeColor } from '@renderer/features/sqlQuery/grid/providerCell';
import { cellText } from '@renderer/features/sqlQuery/grid/providerGrid';
import { referencePath } from '@renderer/results/resultViewer.references';
import { formatDisplayValue, formatInlineJSON } from '@renderer/results/values/extendedJSONDisplay';
import { getRawValue, isExpandable } from '@renderer/results/values/extendedJSONValues';
import { TREE_NODE_INITIAL_LIMIT } from '@renderer/results/views/tableView/tableView.types';
import { isBytesCell, type SqlCell } from '@shared/providers/sql/sqlResult';
import { useState } from 'react';
import { MdChevronRight } from 'react-icons/md';
import { ReferenceCellLink } from './referenceLinks';

/** The top-level fields a peek shows before "Show all". */
const FIELDS_FIRST = 10;
const TOOLTIP_CHARS = 600;

const tooltip = (value: unknown) => getRawValue(value).slice(0, TOOLTIP_CHARS);

function entriesOf(value: unknown, path: string): { name: string; value: unknown; path: string }[] {
  if (Array.isArray(value)) {
    return value.map((item, index) => ({
      name: String(index),
      value: item,
      path: `${path}[${index}]`
    }));
  }
  return Object.entries(value as Record<string, unknown>).map(([key, item]) => ({
    name: key,
    value: item,
    path: path ? `${path}.${key}` : key
  }));
}

function countOf(value: unknown): string {
  const n = Array.isArray(value) ? value.length : Object.keys(value as object).length;
  const noun = Array.isArray(value) ? 'item' : 'field';
  return `${n} ${noun}${n === 1 ? '' : 's'}`;
}

function Node({
  name,
  value,
  path,
  index,
  top,
  row,
  cell
}: {
  name: string;
  value: unknown;
  path: string;
  index: boolean;
  /** A field of the peeked document itself: for a SQL row, a column. */
  top: boolean;
  /** The document is a SQL row. */
  row: boolean;
  /** For a column, its cell in the row as the server sent it. */
  cell?: unknown;
}) {
  // A column of bytes that are not UTF-8, read from the server's cell: a JSON
  // column's value of that shape is JSON.
  const bytes = row && top && isBytesCell(cell as SqlCell) ? (cell as SqlCell) : null;
  const expandable = !bytes && isExpandable(value);
  // A SQL row links by its columns, and a JSON column opens as a tree, so its link sits
  // on the top row, open or not. A value inside it is no column.
  const linked = row ? top : !expandable;
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(TREE_NODE_INITIAL_LIMIT);
  // A fixed key column, so the values of one level line up. An index is one or two digits and
  // takes a narrow one.
  const key = (
    <span
      className={`${index ? 'w-6' : 'w-24'} truncate`}
      title={name}
      style={{
        color: index
          ? 'var(--color-foreground-tertiary)'
          : 'var(--color-section-resultViewer-jsonKeyColor)'
      }}
    >
      {name}
    </span>
  );
  const children = open && expandable ? entriesOf(value, path) : null;
  return (
    <li className="peek-row min-w-0">
      <div className="flex items-center gap-1.5 min-w-0 h-5 pr-1 rounded hover:bg-hover">
        {expandable ? (
          <button
            type="button"
            aria-expanded={open}
            className="shrink-0 flex items-center gap-0.5 rounded text-left focus-visible:outline focus-visible:outline-1 focus-visible:outline-primary"
            onClick={() => {
              setOpen(!open);
              setLimit(TREE_NODE_INITIAL_LIMIT);
            }}
          >
            <MdChevronRight
              size={14}
              aria-hidden="true"
              className={`shrink-0 text-foreground-tertiary motion-safe:transition-transform ${open ? 'rotate-90' : ''}`}
            />
            {key}
          </button>
        ) : (
          <span className="shrink-0 flex items-center gap-0.5">
            <span className="w-3.5 shrink-0" aria-hidden="true" />
            {key}
          </span>
        )}
        <span
          className={`truncate min-w-0 ${bytes ? 'font-mono text-xs' : ''}`}
          title={bytes ? sqlCellTitle(bytes) : tooltip(value)}
          style={bytes ? { color: sqlTypeColor('binary') } : undefined}
        >
          {bytes ? (
            cellText(bytes)
          ) : !expandable ? (
            formatDisplayValue(value)
          ) : open ? (
            <span className="text-foreground-tertiary">{countOf(value)}</span>
          ) : (
            <span className="text-foreground-secondary">{formatInlineJSON(value, 60)}</span>
          )}
        </span>
        {bytes && (
          <span
            className="shrink-0 rounded px-1 text-10 font-sans text-foreground-secondary bg-background-tertiary"
            data-bytes="true"
          >
            bytes
          </span>
        )}
        {linked && <ReferenceCellLink column={referencePath(path)} value={value} />}
      </div>
      {children && (
        <ul className="m-0 p-0 list-none ml-[7px] pl-2 border-l border-border">
          {children.slice(0, limit).map((child) => (
            <Node
              key={child.path}
              name={child.name}
              value={child.value}
              path={child.path}
              index={Array.isArray(value)}
              top={false}
              row={row}
            />
          ))}
          {children.length > limit && (
            <li>
              <button
                type="button"
                className="ml-5 text-10 text-foreground-secondary hover:text-foreground hover:underline underline-offset-2"
                onClick={() => setLimit(limit + TREE_NODE_INITIAL_LIMIT)}
              >
                Show {Math.min(TREE_NODE_INITIAL_LIMIT, children.length - limit)} more of{' '}
                {children.length - limit}
              </button>
            </li>
          )}
        </ul>
      )}
    </li>
  );
}

export function PeekTree({
  document,
  row
}: {
  document: Record<string, unknown>;
  /**
   * The SQL row as the server sent it, when the document is a SQL row: its columns link, and a
   * column whose cell is bytes shows as the grid's bytes cell.
   */
  row?: Record<string, unknown>;
}) {
  const [all, setAll] = useState(false);
  const entries = entriesOf(document, '');
  const shown = all ? entries : entries.slice(0, FIELDS_FIRST);
  return (
    <>
      <ul
        className="m-0 p-0 list-none font-mono text-11 leading-5 select-text"
        data-testid="peek-tree"
      >
        {shown.map((entry) => (
          <Node
            key={entry.path}
            name={entry.name}
            value={entry.value}
            path={entry.path}
            index={false}
            top
            row={row !== undefined}
            cell={row && Object.hasOwn(row, entry.name) ? row[entry.name] : undefined}
          />
        ))}
      </ul>
      {entries.length > FIELDS_FIRST && !all && (
        <button
          type="button"
          className="self-start mt-1 ml-5 text-10 text-foreground-secondary hover:text-foreground underline-offset-2 hover:underline"
          data-testid="peek-show-all"
          onClick={() => setAll(true)}
        >
          Show all {entries.length} fields
        </button>
      )}
    </>
  );
}
