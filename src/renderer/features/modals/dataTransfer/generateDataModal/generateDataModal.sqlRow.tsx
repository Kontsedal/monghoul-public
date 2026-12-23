/**
 * What a SQL column's row adds to MongoDB's field row: the column's type text in
 * place of the type select, and a line of chips under the row. A column fixes its name and type,
 * so the row shows them as text; the chips say what the catalog knows (a key, a foreign key, a
 * default), and a column the generator does not write says why.
 */
import type { SqlGenerateRowInfo } from '@renderer/features/modals/dataTransfer/generateDataModal/generateDataModal.types';
import { Badge } from '@renderer/primitives/display/badge';

/** The column's name, fixed: the row cannot rename a column. */
export const SqlColumnName = ({ name }: { name: string }) => (
  <span
    className="text-xs font-mono truncate min-w-0"
    style={{ color: 'var(--color-foreground)' }}
    title={name}
    data-testid={`generate-column-${name}`}
  >
    {name}
  </span>
);

/** The column's type text, fixed: the row cannot retype a column. */
export const SqlColumnType = ({
  info,
  className
}: {
  info: SqlGenerateRowInfo;
  className: string;
}) => (
  <span
    className={`text-10 font-mono truncate min-w-0 ${className}`}
    style={{ color: 'var(--color-foreground-tertiary)' }}
    title={info.typeText}
  >
    {info.typeText}
  </span>
);

/** The chips under the row, and the reason a locked column takes no value. */
export const SqlColumnFacts = ({ info }: { info: SqlGenerateRowInfo }) => {
  if (info.chips.length === 0 && info.locked === null) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1 pb-1"
      data-testid={`generate-column-facts-${info.column}`}
    >
      {info.chips.map((chip) => (
        <Badge
          key={chip}
          size="xs"
          variant={chip.startsWith('Foreign key') ? 'info' : 'neutral'}
          title={chip}
          className="max-w-full truncate"
        >
          {chip}
        </Badge>
      ))}
      {info.locked !== null && (
        <span
          className="text-10 min-w-0"
          style={{ color: 'var(--color-foreground-tertiary)' }}
          data-testid={`generate-column-locked-${info.column}`}
        >
          {info.locked}
        </span>
      )}
    </div>
  );
};

/** What a source that is not the generator does, in place of the value editor. */
export const SOURCE_TEXT = {
  sequence: "Counts up from the column's largest value, one a row.",
  parent: 'Picks a row of the parent table for each row.'
} as const;
