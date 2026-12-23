/**
 * The column editor's view: a grid of column rows on ONE column template, a header line
 * that names the columns, and under an open row a well on the same template
 * (`modal-conventions-forms.md`, "A settings tree"). Only the name column flexes, so a narrow dialog squeezes the name and never
 * breaks the row. The engine's descriptor says which cells and well lines exist, so the editor has no
 * engine check. Problems show under their field; a problem inside a closed well opens nothing by
 * itself, so the row's mark says how many settings are set and the problem line names the field.
 */
import type { ColumnEditorEngine } from '@renderer/features/modals/sql/columnEditor/columnEditor';
import type { ColumnEditorViewProps } from '@renderer/features/modals/sql/columnEditor/columnEditor.types';
import { memo } from 'react';
import { MdAdd } from 'react-icons/md';
import { ColumnEditorRow } from './columnEditor.row';

export type { ColumnEditorViewProps };

/**
 * The row's columns: disclosure, Name (the one that flexes), Type, Null, PK, move and remove. Below
 * 30rem of the editor's width the Type column leaves the template and its cell takes a line under
 * the Name (`TYPE_CELL`), so a narrow dialog keeps every control readable. The class names are
 * written out whole, so Tailwind finds them.
 */
const TEMPLATES = {
  full: 'grid-cols-[1.25rem_minmax(0,1fr)_minmax(7rem,11rem)_2.5rem_2.5rem_4.25rem] @max-[30rem]:grid-cols-[1.25rem_minmax(0,1fr)_2.5rem_2.5rem_4.25rem]',
  noKey:
    'grid-cols-[1.25rem_minmax(0,1fr)_minmax(7rem,11rem)_2.5rem_4.25rem] @max-[30rem]:grid-cols-[1.25rem_minmax(0,1fr)_2.5rem_4.25rem]',
  single:
    'grid-cols-[1.25rem_minmax(0,1fr)_minmax(7rem,11rem)_2.5rem] @max-[30rem]:grid-cols-[1.25rem_minmax(0,1fr)_2.5rem]'
} as const;

function templateOf(engine: ColumnEditorEngine, single: boolean): string {
  if (single) return TEMPLATES.single;
  return engine.primaryKey ? TEMPLATES.full : TEMPLATES.noKey;
}

export const ColumnEditorView = memo(function ColumnEditorView(props: ColumnEditorViewProps) {
  const { engine, rows, single = false, disabled = false } = props;
  const template = templateOf(engine, single);
  const typeOptions = engine.typeOptions.map((option) => ({
    value: option.type,
    label: option.type,
    description: option.group
  }));
  const tableOptions = (props.referenceTables ?? []).map((name) => ({ value: name, label: name }));

  return (
    <div
      className="@container flex flex-col gap-1"
      ref={(element) => {
        if (!element || props.focusRow === null) return;
        const field = element.querySelector<HTMLInputElement>(
          `[data-column-name="${props.focusRow}"]`
        );
        if (field) {
          field.focus();
          props.onFocusDone();
        }
      }}
    >
      {/* The header names the row's cells, in Add Column's one row too: a bare box has no meaning. */}
      <div
        className={`grid items-center gap-1.5 px-1.5 text-10 font-mono uppercase text-foreground-tertiary ${template}`}
        aria-hidden="true"
      >
        <span />
        <span>Name</span>
        <span className="@max-[30rem]:hidden">Type</span>
        <span className="text-center">Null</span>
        {engine.primaryKey && !single && <span className="text-center">PK</span>}
        {!single && <span />}
      </div>
      {rows.map((row, index) => (
        <ColumnEditorRow
          key={row.id}
          editor={props}
          row={row}
          index={index}
          template={template}
          typeOptions={typeOptions}
          tableOptions={tableOptions}
        />
      ))}

      {!single && (
        <button
          type="button"
          onClick={props.onAdd}
          disabled={disabled}
          data-testid="column-add"
          className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md transition-colors border border-dashed text-foreground-tertiary border-[var(--color-border-control)] hover:text-primary hover:border-primary hover:bg-[color-mix(in_srgb,var(--color-primary)_6%,transparent)]"
        >
          <MdAdd size={14} aria-hidden="true" />
          Add Column
        </button>
      )}
    </div>
  );
});
