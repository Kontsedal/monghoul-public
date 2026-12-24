import { cellText } from '@renderer/features/sqlQuery/grid/providerGrid';
import { type SqlJsonCell, sqlJsonRefusal } from '@renderer/features/sqlQuery/json/providerJson';
import { getTypeName } from '@renderer/results/values/extendedJSONValues';
import { cellRuns, type MeasureRun } from '@renderer/results/views/tableView/columnAutoFit';
import {
  HighlightCellValue,
  HighlightText
} from '@renderer/results/views/tableView/tableHighlight';
import { getMongoTypeColorCSS } from '@renderer/theme/mongoTypes';
import {
  dateDisplayParts,
  formatCalendarText,
  formatDateNode,
  RELATIVE_SUFFIX_GAP_EM,
  RELATIVE_SUFFIX_SCALE,
  useDateDisplayFormat
} from '@renderer/utils/dateDisplayFormat';
import { PLAIN_LOOK, type SqlColumnLook } from '@renderer/workspace/providers/sql/sqlColumnLook';
import {
  isBytesCell,
  isCutCell,
  type SqlCategory,
  type SqlCell
} from '@shared/providers/sql/sqlResult';

/**
 * The look of a value of each category: the theme's type color of the same type and MongoDB's
 * face, so a SQL number, date or text reads as the same thing on a MongoDB
 * tab, and every PostgreSQL type has a color the theme editor sets. The text has no quotes: it is
 * the server's text, not JSON.
 */
const CATEGORY_LOOK: Record<SqlCategory, { token: string; className: string }> = {
  integer: { token: 'int32', className: '' },
  decimal: { token: 'decimal128', className: '' },
  float: { token: 'double', className: '' },
  boolean: { token: 'boolean', className: 'font-medium' },
  date: { token: 'date', className: 'font-mono text-xs' },
  time: { token: 'date', className: 'font-mono text-xs' },
  timestamp: { token: 'timestamp', className: 'font-mono text-xs' },
  interval: { token: 'interval', className: 'font-mono text-xs' },
  json: { token: 'object', className: 'font-mono text-xs' },
  array: { token: 'array', className: 'font-mono text-xs' },
  binary: { token: 'binary', className: 'font-mono text-xs' },
  text: { token: 'string', className: '' },
  other: { token: 'other', className: '' }
};

/** Whether a category's cells draw in the monospace face, as the cell under edit then does. */
export const isMonoCategory = (category: SqlCategory): boolean =>
  CATEGORY_LOOK[category].className.includes('font-mono');

export function sqlTypeColor(category: SqlCategory, token?: string | null): string {
  return getMongoTypeColorCSS(token ?? CATEGORY_LOOK[category].token);
}

/**
 * What a SQL cell holds in the shared result grid: NULL, empty text and a cut
 * value each look different, and the search marks its matches. Copy uses the raw value.
 * A JSON value draws MongoDB's look of the same value, and an object or array its preview.
 */
export function SqlCellValue({
  cell,
  keyword,
  search,
  category,
  look = PLAIN_LOOK,
  json,
  rowIndex
}: {
  cell: SqlCell;
  /** A staged keyword the cell draws in place of its value: DEFAULT. */
  keyword?: 'DEFAULT' | undefined;
  search: string;
  category: SqlCategory;
  /** The column's look: its type's own color and whether a value is an instant. */
  look?: SqlColumnLook;
  /** The cell's read as JSON (`sqlJsonCell`), when its column is `json` or `jsonb`. */
  json?: SqlJsonCell | undefined;
  /** The cell's row in the payload, for a look whose display depends on the row. */
  rowIndex?: number;
}) {
  // MongoDB's date display setting re-draws an instant.
  useDateDisplayFormat();
  if (keyword) {
    return (
      <div
        className="tv-cell__content italic font-medium"
        style={{ color: 'var(--color-foreground-secondary)' }}
        data-default="true"
      >
        <span className="sr-only">SQL </span>
        {keyword}
      </div>
    );
  }
  if (json?.kind === 'expandable' || json?.kind === 'scalar') {
    return (
      <div className="tv-cell__content">
        <HighlightCellValue value={json.value} search={search} />
      </div>
    );
  }
  // The engine's display of the cell: escapes, words, a dim empty cell.
  const display = look.display?.(cell, rowIndex) ?? null;
  if (display) {
    return (
      <>
        <div
          className={`tv-cell__content ${CATEGORY_LOOK[display.binary ? 'binary' : category].className}`}
          style={{
            color: display.dim
              ? 'var(--color-foreground-tertiary)'
              : display.binary
                ? 'var(--color-mongo-type-binary)'
                : sqlTypeColor(category, look.token)
          }}
          data-display="true"
        >
          <HighlightText text={display.text} search={search} />
        </div>
        {isCutCell(cell) && (
          <span
            className="ml-1 shrink-0 rounded px-1 text-10 font-sans text-foreground-secondary bg-background-tertiary"
            data-truncated="true"
          >
            cut
          </span>
        )}
      </>
    );
  }
  if (cell === null) {
    return (
      <div
        className="tv-cell__content italic font-medium"
        style={{ color: 'var(--color-section-resultViewer-jsonNullColor)' }}
        data-null="true"
      >
        {/* A screen reader tells it from the text `NULL`. */}
        <span className="sr-only">SQL </span>NULL
      </div>
    );
  }
  const text = cellText(cell) as string;
  if (text === '' && typeof cell === 'string') {
    return (
      <div className="tv-cell__content text-foreground-tertiary">
        <span className="sr-only">Empty text</span>
      </div>
    );
  }
  // Bytes that are not UTF-8 draw as binary in any column, with a badge.
  const shown = isBytesCell(cell) ? 'binary' : category;
  const face = CATEGORY_LOOK[shown];
  // An instant (PostgreSQL's timestamptz, a ClickHouse DateTime in its zone) draws in the app's
  // date display format, as a MongoDB date does. A date or a timestamp with no zone keeps
  // the server's text; the title, copy, export and the edit bar keep the exact text of every one.
  const instant = look.instant && typeof cell === 'string' ? look.instant(cell) : null;
  // A date and a timestamp with no zone follow the format where it needs no zone. A
  // column of instants never does: its null instant is on purpose, such as a ClickHouse DateTime
  // in the repeated hour of a daylight-saving change, which keeps the server's text.
  const calendar = look.instant ? null : calendarOf(cell, category);
  return (
    <>
      <div
        className={`tv-cell__content ${face.className}`}
        style={{ color: sqlTypeColor(shown, isBytesCell(cell) ? null : look.token) }}
      >
        {/* Find marks the date as it draws. */}
        {instant ? (
          formatDateNode(instant, (main) => <HighlightText text={main} search={search} />)
        ) : (
          <HighlightText text={calendar ?? text} search={search} />
        )}
      </div>
      {isBytesCell(cell) && (
        <span
          className="ml-1 shrink-0 rounded px-1 text-10 font-sans text-foreground-secondary bg-background-tertiary"
          data-bytes="true"
        >
          bytes
        </span>
      )}
      {isCutCell(cell) && (
        <span
          className="ml-1 shrink-0 rounded px-1 text-10 font-sans text-foreground-secondary bg-background-tertiary"
          data-truncated="true"
        >
          cut
        </span>
      )}
    </>
  );
}

/** A `date` or zone-free `timestamp` cell's text in the date display format, or null. */
function calendarOf(cell: SqlCell, category: SqlCategory): string | null {
  if (typeof cell !== 'string' || (category !== 'date' && category !== 'timestamp')) return null;
  return formatCalendarText(cell);
}

/**
 * The cell's title: its whole text up to 2,000 characters, or what it is. A JSON value that
 * expands has MongoDB's title (its type and `Click to expand`); one that cannot says why. A look
 * with its own title gives it first, in its engine's words (Redis).
 */
export function sqlCellTitle(
  cell: SqlCell,
  json?: SqlJsonCell,
  look?: SqlColumnLook,
  rowIndex?: number
): string | undefined {
  if (json?.kind === 'expandable') return `${getTypeName(json.value)} · Click to expand`;
  const own = look?.title?.(cell, rowIndex);
  if (own !== undefined) return own;
  const title = textTitle(cell);
  const refusal = json ? sqlJsonRefusal(json) : null;
  if (!refusal) return title;
  return title === undefined ? refusal : `${title}\n\n${refusal}`;
}

function textTitle(cell: SqlCell): string | undefined {
  // Not `NULL`, which is also the title of the text 'NULL'.
  if (cell === null) return 'SQL NULL';
  const text = cellText(cell) as string;
  if (isBytesCell(cell)) {
    const bytes = (n: number) => `${n.toLocaleString('en-US')} ${n === 1 ? 'byte' : 'bytes'}`;
    const what = `Bytes that are not UTF-8 text, shown as hex: ${bytes(cell.originalBytes)}.`;
    if (isCutCell(cell)) {
      return `${what} Cut at ${bytes(cell.hex.length / 2)}. Open the value to see the whole start.`;
    }
    return text.length <= 2000 ? `${what}\n${text}` : what;
  }
  if (isCutCell(cell)) {
    return `Cut at ${text.length.toLocaleString('en-US')} characters of ${cell.originalBytes.toLocaleString('en-US')} bytes. Open the value to see the whole start.`;
  }
  if (text === '') return 'Empty text';
  return text.length <= 2000 ? text : undefined;
}

/**
 * What a cell draws, for Fit Column Width: the text in its category's face (`mono` for the
 * `font-mono` ones, the cell face for the rest), with the `cut` badge.
 */
export function sqlCellRuns(value: unknown): MeasureRun[] {
  const {
    cell,
    category,
    json,
    look = PLAIN_LOOK,
    rowIndex
  } = value as {
    cell: SqlCell;
    category: SqlCategory;
    json?: SqlJsonCell;
    look?: SqlColumnLook;
    rowIndex?: number;
  };
  // MongoDB's preview, measured as MongoDB measures it.
  if (json?.kind === 'expandable' || json?.kind === 'scalar') return cellRuns(json.value);
  const display = cell === undefined ? null : (look.display?.(cell, rowIndex) ?? null);
  if (display) {
    const runs: MeasureRun[] = [{ text: display.text, face: display.binary ? 'mono' : 'cell' }];
    if (isCutCell(cell)) runs.push({ text: 'cut', face: 'xs', gapEm: 0.5 });
    return runs;
  }
  if (cell === null || cell === undefined) {
    return [{ text: 'NULL', face: 'cell', italic: true, medium: true }];
  }
  const text = cellText(cell) ?? '';
  const mono =
    CATEGORY_LOOK[isBytesCell(cell) ? 'binary' : category].className.includes('font-mono');
  // An instant is measured as it draws: the date display format and its suffix.
  const instant = look.instant && typeof cell === 'string' ? look.instant(cell) : null;
  if (instant) {
    const { main, suffix } = dateDisplayParts(instant);
    const face = mono ? 'mono' : 'cell';
    return suffix
      ? [
          { text: main, face },
          { text: suffix, face, scale: RELATIVE_SUFFIX_SCALE, gapEm: RELATIVE_SUFFIX_GAP_EM }
        ]
      : [{ text: main, face }];
  }
  const runs: MeasureRun[] = [
    {
      text: (look.instant ? null : calendarOf(cell, category)) ?? text,
      face: mono ? 'mono' : 'cell',
      ...(category === 'boolean' ? { medium: true } : {})
    }
  ];
  if (isBytesCell(cell)) runs.push({ text: 'bytes', face: 'xs', gapEm: 0.5 });
  if (isCutCell(cell)) runs.push({ text: 'cut', face: 'xs', gapEm: 0.5 });
  return runs;
}
