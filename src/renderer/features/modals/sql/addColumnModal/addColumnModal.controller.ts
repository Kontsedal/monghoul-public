/**
 * Add Column: one row of the column editor, with its settings open, and on
 * ClickHouse the column's position. The engine's limits show in place: the builder names SQLite's
 * ADD COLUMN rules as field problems, and `addColumnNotes` says what PostgreSQL does to a table
 * with rows. Create, Open as Draft, the problems and the close are Create Table's
 * (`tableDesignDialog.ts`).
 */
import { computed, defineController, signal } from '@kontsedal/olas-core';
import { designTableName } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  AddColumnDesign,
  ColumnDesign,
  ColumnPosition,
  TableTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { columnEditorEngine, createColumnEditor, newColumn } from '../columnEditor/columnEditor';
import { createDesignDialogState } from '../tableDesignDialog';
import type { AddColumnModalProps } from '../tableDialogs.types';
import { readTableFacts } from '../tableFacts';

export type { AddColumnModalProps } from '../tableDialogs.types';

/**
 * The notes under an added column, by its shape: what the statement does to a table that has rows.
 * They are notes, not problems: the server decides, and the words say "such as" where the shape is
 * a guess.
 */
export function addColumnNotes(engine: TableTarget['providerId'], column: ColumnDesign): string[] {
  if (engine !== 'postgresql') return [];
  const notes: string[] = [];
  const fallback = column.defaultExpression.trim();
  const serial = /^(smallserial|serial|bigserial|serial2|serial4|serial8)$/i.test(
    column.type.trim()
  );
  if (!column.nullable && fallback === '' && (column.identity ?? 'none') === 'none' && !serial) {
    notes.push('The statement fails when the table has rows. Add a default, or allow NULL.');
  }
  const volatile =
    /\b(gen_random_uuid|uuid_generate_v\w+|uuidv[47]|random|clock_timestamp|timeofday|nextval)\s*\(/i;
  // A serial column fills the rows it adds a value to from its sequence, as such a default does.
  if (volatile.test(fallback) || serial) {
    notes.push(
      'A default that gives a new value for each row, such as gen_random_uuid(), rewrites the table under a lock.'
    );
  }
  if ((column.identity ?? 'none') !== 'none' || column.unique) {
    notes.push('This rewrites or indexes the table under a lock.');
  }
  return notes;
}

export const addColumnModalController = defineController(
  (ctx, props: AddColumnModalProps & { modalId: string }) => {
    const { connectionId, connectionName, modalId, target } = props;
    const engine = target.providerId;
    // SQLite: a STRICT table takes a short list of types, so the suggestions and the builder's
    // check both follow its facts.
    const strict = signal(false);
    const editor = createColumnEditor(engine, [newColumn(columnEditorEngine(engine))], strict);
    const firstId = editor.rows.peek()[0]?.id;
    if (firstId !== undefined) editor.setOpen(firstId, true);
    const position = signal<ColumnPosition>({ kind: 'last' });
    const columnNames = signal<string[]>([]);
    void readTableFacts(ctx.deps, connectionId, props.configRevision, target)
      .then((facts) => {
        columnNames.set(facts.columnNames);
        strict.set(facts.options.strict === true);
      })
      .catch(() => undefined);

    const column = computed(() => editor.rows.value[0]?.column ?? newColumn(editor.engine));
    const design = computed<AddColumnDesign>(() => ({
      action: 'add-column',
      target,
      column: column.value,
      ...(engine === 'clickhouse' ? { position: position.value } : {}),
      ...(engine === 'sqlite' && strict.value ? { strict: true } : {})
    }));
    const dialog = createDesignDialogState(ctx, connectionId, design);
    const close = () => ctx.deps.modals.close(modalId);

    async function submit(): Promise<void> {
      const added = design.peek();
      if (!(await dialog.run())) return;
      ctx.deps.toast.success(`Added column ${added.column.name} to ${designTableName(added)}`);
      close();
    }

    async function requestClose(): Promise<void> {
      if (dialog.pending.peek()) return;
      if (editor.changed()) {
        const discard = await ctx.deps.confirm.ask({
          title: 'Discard this column?',
          message: 'The column you set is not saved.',
          confirmLabel: 'Discard',
          cancelLabel: 'Keep Editing',
          variant: 'danger'
        });
        if (!discard) return;
      }
      close();
    }

    return {
      modalId,
      connectionName,
      engine,
      target,
      editor,
      position,
      columnNames,
      notes: computed(() => addColumnNotes(engine, column.value)),
      design,
      dialog,
      canCreate: computed(
        () => !dialog.readOnly.value && !dialog.pending.value && !dialog.blocked.value
      ),
      submit,
      openAsDraft: async () => {
        if (await dialog.openDraft()) close();
      },
      requestClose,
      stop: dialog.stop
    };
  }
);
