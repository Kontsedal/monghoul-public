/**
 * Create Table: a table's name, its columns in the column editor, the engine's
 * table options, and the statement it runs, for PostgreSQL, SQLite and ClickHouse. Create runs the
 * design through the write review (`runSqlDesignAction`); Open as Draft opens the same text. A run
 * that fails keeps the dialog open with the server's text in place. A close with changes asks
 * first, because a lost ten-column design is the worst way this dialog can fail.
 *
 * Create Table Like This opens the same dialog with `like`: the columns and the options of a
 * table, read from its description before the dialog opens.
 */
import { computed, defineController, signal } from '@kontsedal/olas-core';
import {
  clickhouseKeyName,
  isNullableType
} from '@shared/providers/sql/tableDesign/clickhouseDesign';
import { designTableName } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  CreateTableDesign,
  DesignTarget
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { columnEditorEngine, createColumnEditor, firstColumn } from '../columnEditor/columnEditor';
import { createDesignDialogState } from '../tableDesignDialog';
import type { CreateTableModalProps } from '../tableDialogs.types';
import { revealNewTable } from './createTableModal.reveal';

export type { CreateTableLike, CreateTableModalProps } from '../tableDialogs.types';

/** The ClickHouse fields under the closed "Partition, primary key, TTL, settings and comment". */
const MORE_FIELDS: ReadonlySet<string> = new Set([
  'partitionBy',
  'primaryKey',
  'ttl',
  'settings',
  'comment'
]);

/** The ClickHouse options' start: MergeTree sorted by the first column. */
const CLICKHOUSE_OPTIONS = {
  engine: 'MergeTree',
  engineParameters: '',
  orderBy: 'id',
  partitionBy: '',
  primaryKey: '',
  ttl: '',
  settings: '',
  comment: ''
};

export const createTableModalController = defineController(
  (ctx, props: CreateTableModalProps & { modalId: string }) => {
    const { connectionId, connectionName, modalId, like } = props;
    const engine = props.target.providerId;
    const editorEngine = columnEditorEngine(engine);
    /** SQLite's STRICT box: the type suggestions follow it. */
    const strict = signal(like?.options.strict ?? false);
    const editor = createColumnEditor(engine, like?.columns ?? [firstColumn(editorEngine)], strict);

    const name = signal(like ? `${like.sourceName.split('.').pop() ?? 'table'}_copy` : '');
    /** PostgreSQL's schema: the row's, or `public` from a database row. */
    const schema = signal(props.target.providerId === 'postgresql' ? props.target.schema : '');
    const withoutRowid = signal(like?.options.withoutRowid ?? false);
    const clickhouse = signal({
      ...CLICKHOUSE_OPTIONS,
      ...(like ? { orderBy: '' } : {}),
      ...Object.fromEntries(
        Object.entries(like?.options ?? {}).filter(([key]) => key in CLICKHOUSE_OPTIONS)
      )
    } as typeof CLICKHOUSE_OPTIONS);
    /** The user typed Order by: until then it follows the first column's name. */
    const orderByTouched = signal(like !== undefined);
    /**
     * The first column as a sorting key: quoted when it is not a plain name, and none for a
     * Nullable column, which ClickHouse refuses as a key.
     */
    const firstName = computed(() => {
      const first = editor.rows.value[0]?.column;
      const name = first?.name.trim() ?? '';
      if (!first || name === '' || first.nullable || isNullableType(first.type)) return '';
      return clickhouseKeyName(name);
    });
    /** The ClickHouse options as the dialog shows and builds them. */
    const clickhouseShown = computed(() => ({
      ...clickhouse.value,
      orderBy: orderByTouched.value ? clickhouse.value.orderBy : firstName.value
    }));
    /** SQLite's options start closed; ClickHouse's engine section starts open. */
    const optionsOpen = signal(engine === 'clickhouse' || strict.value || withoutRowid.value);
    const moreOpen = signal(false);

    const target = computed<DesignTarget>(() =>
      props.target.providerId === 'postgresql'
        ? { ...props.target, schema: schema.value }
        : props.target
    );

    const design = computed<CreateTableDesign>(() => ({
      action: 'create-table',
      target: target.value,
      name: name.value,
      columns: editor.rows.value.map((row) => row.column),
      ifNotExists: false,
      ...(engine === 'sqlite' ? { strict: strict.value, withoutRowid: withoutRowid.value } : {}),
      ...(engine === 'clickhouse' ? clickhouseShown.value : {})
    }));

    const dialog = createDesignDialogState(ctx, connectionId, design);
    // A problem inside a closed section opens it, so the mark the hint points at is on screen.
    ctx.effect(() => {
      const paths = dialog.problems.value.map((problem) => problem.path);
      if (paths.some((path) => path === 'strict' || path === 'withoutRowid')) optionsOpen.set(true);
      if (paths.some((path) => MORE_FIELDS.has(path))) moreOpen.set(true);
    });
    const start = JSON.stringify({
      name: name.value,
      schema: schema.value,
      strict: strict.value,
      withoutRowid: withoutRowid.value,
      clickhouse: clickhouse.value
    });
    const changed = () =>
      editor.changed() ||
      JSON.stringify({
        name: name.peek(),
        schema: schema.peek(),
        strict: strict.peek(),
        withoutRowid: withoutRowid.peek(),
        clickhouse: clickhouse.peek()
      }) !== start;

    const close = () => ctx.deps.modals.close(modalId);

    async function submit(): Promise<void> {
      const created = design.peek();
      if (!(await dialog.run())) return;
      ctx.deps.toast.success(`Created table ${designTableName(created)}`);
      close();
      revealNewTable(ctx.deps, connectionId, created);
    }

    async function openAsDraft(): Promise<void> {
      if (await dialog.openDraft()) close();
    }

    /** Cancel, Escape and the backdrop: a dialog with changes asks first. */
    async function requestClose(): Promise<void> {
      if (dialog.pending.peek()) return;
      if (changed()) {
        const discard = await ctx.deps.confirm.ask({
          title: 'Discard this table?',
          message: 'The name, the columns and the options you set are not saved.',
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
      like,
      editor,
      name,
      schema,
      strict,
      withoutRowid,
      clickhouse: clickhouseShown,
      setClickhouse: (patch: Partial<typeof CLICKHOUSE_OPTIONS>) => {
        if (patch.orderBy !== undefined) orderByTouched.set(true);
        clickhouse.set({ ...clickhouseShown.value, ...patch });
      },
      optionsOpen,
      moreOpen,
      design,
      dialog,
      canCreate: computed(
        () => !dialog.readOnly.value && !dialog.pending.value && !dialog.blocked.value
      ),
      submit,
      openAsDraft,
      requestClose,
      stop: dialog.stop
    };
  }
);
