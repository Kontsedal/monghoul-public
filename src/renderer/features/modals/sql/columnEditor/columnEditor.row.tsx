/** One column of the editor: its line of cells, its well when open, and its problems. */
import { AutocompleteInput } from '@renderer/components/autocompleteInput';
import {
  type ColumnRow,
  wellValuesSet
} from '@renderer/features/modals/sql/columnEditor/columnEditor';
import type {
  ColumnEditorViewProps,
  ColumnRowScope
} from '@renderer/features/modals/sql/columnEditor/columnEditor.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { Input } from '@renderer/primitives/form/input';
import type { ColumnDesign } from '@shared/providers/sql/tableDesign/tableDesign.types';
import type React from 'react';
import { MdChevronRight, MdDelete, MdKeyboardArrowDown, MdKeyboardArrowUp } from 'react-icons/md';
import { ColumnWell, type TableOption } from './columnEditor.well';

/** Where the Type cell goes once its column leaves the template (`TEMPLATES` in the view). */
const TYPE_CELL = '@max-[30rem]:col-start-2 @max-[30rem]:col-end-[-1] @max-[30rem]:row-start-2';

export function ColumnEditorRow({
  editor,
  row,
  index,
  template,
  typeOptions,
  tableOptions
}: {
  editor: ColumnEditorViewProps;
  row: ColumnRow;
  index: number;
  /** The grid template the header line and every row share. */
  template: string;
  typeOptions: { value: string; label: string; description: string }[];
  tableOptions: TableOption[];
}) {
  const { engine, single = false, disabled = false } = editor;
  const { column } = row;
  const path = editor.pathOf(index);
  const set = wellValuesSet(engine, column);
  const errors = editor.problems.filter((problem) => problem.path.startsWith(`${path}.`));
  const open = single || row.open;
  const label = column.name === '' ? `column ${index + 1}` : column.name;
  const problemOf = (field: string) =>
    editor.problems.find((problem) => problem.path === `${path}.${field}`)?.message;
  const update = (patch: Partial<ColumnDesign>) => editor.onUpdate(row.id, patch);
  const scope: ColumnRowScope = { engine, column, label, single, disabled, problemOf, update };

  /** Enter moves to the next row; Mod+Enter runs the dialog's primary action. */
  const keyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (event.metaKey || event.ctrlKey) editor.onSubmitKey();
    else editor.onEnter(row.id);
  };

  return (
    <div
      className="rounded-md px-1.5 py-1"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--color-background-tertiary) 50%, transparent)'
      }}
      data-testid={`column-row-${index}`}
    >
      <div className={`grid items-center gap-1.5 ${template}`}>
        {single ? (
          <span />
        ) : (
          <button
            type="button"
            onClick={() => editor.onSetOpen(row.id, !row.open)}
            className="relative flex h-7 w-5 items-center justify-center rounded text-foreground-tertiary hover:text-foreground"
            aria-expanded={row.open}
            aria-label={`Settings of ${label}`}
            title={set.length > 0 ? `Set: ${set.join(', ')}` : 'Default, unique, references'}
          >
            <MdChevronRight
              size={14}
              aria-hidden="true"
              className={row.open ? 'rotate-90 transition-transform' : 'transition-transform'}
            />
            {!row.open && set.length > 0 && (
              <span
                className="absolute right-0 top-1 size-1 rounded-full bg-[var(--color-foreground-tertiary)]"
                aria-hidden="true"
              />
            )}
          </button>
        )}
        <Input
          value={column.name}
          onChange={(event) => update({ name: event.target.value })}
          onKeyDown={keyDown}
          placeholder="name"
          inputSize="sm"
          className="font-mono"
          aria-label={`Name of column ${index + 1}`}
          invalid={problemOf('name') !== undefined}
          disabled={disabled}
          data-column-name={row.id}
          data-testid={`column-name-${index}`}
        />
        <AutocompleteInput
          value={column.type}
          onChange={(value) => update({ type: value })}
          onSelect={(value) => update({ type: value })}
          options={typeOptions}
          showAllOnFocus
          maxResults={30}
          inputSize="sm"
          wrapperClassName={`font-mono ${TYPE_CELL}`}
          ariaLabel={`Type of ${label}`}
          invalid={problemOf('type') !== undefined}
          disabled={disabled}
          onKeyDown={keyDown}
          data-testid={`column-type-${index}`}
        />
        <div className="flex justify-center">
          <Checkbox
            checked={column.nullable}
            onChange={(checked) => update({ nullable: checked })}
            ariaLabel={`${label} allows NULL`}
            disabled={disabled || column.primaryKey}
          />
        </div>
        {engine.primaryKey && !single && (
          <div className="flex justify-center">
            <Checkbox
              checked={column.primaryKey}
              onChange={(checked) => update({ primaryKey: checked })}
              ariaLabel={`${label} is in the primary key`}
              disabled={disabled}
            />
          </div>
        )}
        {!single && (
          <div className="flex items-center justify-end gap-0.5">
            {editor.rows.length > 1 && (
              <div className="flex flex-col">
                <button
                  type="button"
                  onClick={() => editor.onMove(row.id, -1)}
                  disabled={index === 0 || disabled}
                  className="leading-none text-foreground-tertiary hover:text-foreground disabled:text-disabled"
                  title="Move up"
                  aria-label={`Move ${label} up`}
                >
                  <MdKeyboardArrowUp size={14} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={() => editor.onMove(row.id, 1)}
                  disabled={index === editor.rows.length - 1 || disabled}
                  className="leading-none text-foreground-tertiary hover:text-foreground disabled:text-disabled"
                  title="Move down"
                  aria-label={`Move ${label} down`}
                >
                  <MdKeyboardArrowDown size={14} aria-hidden="true" />
                </button>
              </div>
            )}
            {editor.rows.length > 1 && (
              <Button
                type="button"
                variant="dangerGhost"
                size="xs"
                onClick={() => editor.onRemove(row.id)}
                title={`Remove ${label}`}
                aria-label={`Remove ${label}`}
                disabled={disabled}
              >
                <MdDelete size={14} aria-hidden="true" />
              </Button>
            )}
          </div>
        )}
      </div>

      {open && (
        <div className={`mt-1.5 grid gap-1.5 ${template}`} data-testid={`column-well-${index}`}>
          <ColumnWell scope={scope} tableOptions={tableOptions} />
        </div>
      )}

      {errors.length > 0 && (
        <ul className="mt-1 pl-6 text-xs text-error" data-testid={`column-problems-${index}`}>
          {errors.map((problem) => (
            <li key={problem.path}>{problem.message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
