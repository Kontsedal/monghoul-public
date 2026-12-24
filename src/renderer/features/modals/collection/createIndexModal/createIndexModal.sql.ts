/**
 * Create Index on a SQL table: MongoDB's window with the engine's options. The
 * keys are the shared rows; a text equal to a listed column is a column key, any other text is an
 * expression, and the row says so. PostgreSQL adds its method, INCLUDE and CONCURRENTLY (on by
 * default, off for a partitioned table, which refuses it); SQLite needs a name and fills one from
 * the keys until the user types one; ClickHouse makes a skip index, and "Build for existing data"
 * runs MATERIALIZE INDEX after it, as its own reviewed mutation.
 *
 * An index build can take long, so the footer shows Stop while it runs, and the dialog keeps the
 * server's text and its notices in place when it does not succeed.
 */
import { type Ctx, computed, signal } from '@kontsedal/olas-core';
import {
  cancelSqlDesignAction,
  runSqlDesignAction
} from '@renderer/workspace/providers/sql/sqlDesignActions';
import {
  CLICKHOUSE_SKIP_TYPES,
  SKIP_GRANULARITY_MAX
} from '@shared/providers/sql/tableDesign/clickhouseDesign';
import { designTableName } from '@shared/providers/sql/tableDesign/tableDesign';
import type {
  CreateIndexDesign,
  PostgresqlIndexMethod
} from '@shared/providers/sql/tableDesign/tableDesign.types';
import { createDesignDialogState, noteOf } from '../../sql/tableDesignDialog';
import { readTableFacts } from '../../sql/tableFacts';
import type { CreateIndexSqlProps, IndexField } from './createIndexModal.types';

const METHODS: { value: PostgresqlIndexMethod; label: string; description: string }[] = [
  { value: 'btree', label: 'B-tree', description: 'Equality and ranges, and sorting' },
  { value: 'hash', label: 'Hash', description: 'Equality only' },
  { value: 'gin', label: 'GIN', description: 'Arrays, jsonb and full text' },
  { value: 'gist', label: 'GiST', description: 'Geometry, ranges and nearest' },
  { value: 'spgist', label: 'SP-GiST', description: 'Points and prefixes' },
  { value: 'brin', label: 'BRIN', description: 'Large tables in physical order' }
];

/** SQLite's name of an index from its table and its key columns, at most 60 characters. */
export function sqliteIndexName(table: string, keys: readonly string[]): string {
  const words = keys.filter((key) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(key));
  return [table, ...words, 'idx'].join('_').slice(0, 60);
}

export function createSqlIndexController(
  ctx: Ctx,
  props: {
    connectionId: string;
    connectionName: string;
    dbName: string;
    collectionName: string;
    modalId: string;
    sql: CreateIndexSqlProps;
  }
) {
  const { connectionId, modalId, sql } = props;
  const table = sql.target;
  const engine = table.providerId;

  const columnNames = signal<string[]>([]);
  const partitioned = signal(false);
  /** The table's facts came back (or failed): Concurrently waits for them on PostgreSQL. */
  const factsLoaded = signal(false);
  void readTableFacts(ctx.deps, connectionId, sql.configRevision, table, sql.relation)
    .then((facts) => {
      columnNames.set(facts.columnNames);
      partitioned.set(facts.partitioned);
      // On by default, except on a partitioned table, which refuses it.
      if (!concurrentlyTouched) concurrently.set(engine === 'postgresql' && !facts.partitioned);
    })
    .catch(() => {
      if (!concurrentlyTouched) concurrently.set(engine === 'postgresql');
    })
    .finally(() => factsLoaded.set(true));

  const fields = signal<IndexField[]>([{ id: '1', field: '', order: 1 }]);
  let nextRowId = 1;
  const indexName = signal('');
  /** SQLite's name follows the keys until the user types one. */
  const nameTouched = signal(false);
  const unique = signal(false);
  const where = signal('');
  const method = signal<PostgresqlIndexMethod>('btree');
  const include = signal('');
  const concurrently = signal(false);
  let concurrentlyTouched = false;
  const skipType = signal('minmax');
  const skipTypeParameters = signal('');
  const granularity = signal('1');
  const buildExisting = signal(false);

  const filledKeys = computed(() => fields.value.filter((field) => field.field.trim() !== ''));
  const autoName = computed(() =>
    sqliteIndexName(
      table.table,
      filledKeys.value.map((field) => field.field.trim())
    )
  );
  const name = computed(() =>
    engine === 'sqlite' && !nameTouched.value ? autoName.value : indexName.value
  );

  const design = computed<CreateIndexDesign>(() => {
    const listed = new Set(columnNames.value);
    const base: CreateIndexDesign = {
      action: 'create-index',
      target: table,
      name: name.value.trim(),
      keys: filledKeys.value.map((field) => ({
        kind: listed.has(field.field.trim()) ? 'column' : 'expression',
        value: field.field.trim(),
        direction: field.order === -1 ? 'desc' : 'asc',
        nulls: null
      })),
      unique: unique.value,
      where: where.value
    };
    if (engine === 'postgresql') {
      return {
        ...base,
        method: method.value,
        include: include.value
          .split(',')
          .map((part) => part.trim())
          .filter((part) => part !== ''),
        concurrently: concurrently.value
      };
    }
    if (engine === 'clickhouse') {
      return {
        ...base,
        skipType: skipType.value,
        skipTypeParameters: skipTypeParameters.value,
        granularity: Number(granularity.value)
      };
    }
    return base;
  });

  const dialog = createDesignDialogState(ctx, connectionId, design);
  const running = signal(false);
  /** MATERIALIZE INDEX went to the server: its Stop shows. */
  const buildSent = signal(false);
  let materializeId: string | null = null;
  /** Stop came before MATERIALIZE INDEX went out: it does not go out. */
  let buildStopped = false;

  async function submit(): Promise<void> {
    const created = design.peek();
    if (!(await dialog.run())) return;
    const tableName = designTableName(created);
    if (engine === 'clickhouse' && buildExisting.peek()) {
      // The fields stay locked through the build; Stop shows once MATERIALIZE INDEX went out,
      // never behind its own confirm.
      running.set(true);
      materializeId = `${modalId}-materialize-${Date.now()}`;
      buildStopped = false;
      const build = await runSqlDesignAction(
        ctx.deps,
        connectionId,
        { action: 'materialize-index', target: table, name: created.name },
        materializeId,
        { onExecute: () => buildSent.set(true), stopped: () => buildStopped }
      );
      running.set(false);
      buildSent.set(false);
      materializeId = null;
      ctx.deps.modals.close(modalId);
      if (build.status !== 'success') {
        // The index is there either way: only its build for the old parts did not run.
        ctx.deps.toast.warning(
          `Added index ${created.name} to ${tableName}. It was not built for the data the table already has.`,
          build.status === 'declined' ? {} : { detail: noteOf(build).message }
        );
        return;
      }
      ctx.deps.toast.success(`Added and built index ${created.name} on ${tableName}`);
      return;
    }
    ctx.deps.toast.success(
      created.name === ''
        ? `Created an index on ${tableName}`
        : `Created index ${created.name} on ${tableName}`
    );
    ctx.deps.modals.close(modalId);
  }

  const skipDefault = (type: string) =>
    CLICKHOUSE_SKIP_TYPES.find((entry) => entry.type === type)?.parameters ?? '';

  return {
    kind: 'sql' as const,
    connectionId,
    connectionName: props.connectionName,
    dbName: props.dbName,
    collectionName: props.collectionName,
    modalId,
    closeModal: (id: string) => ctx.deps.modals.close(id),
    engine,
    target: table,
    relation: sql.relation,
    fields,
    columnNames,
    partitioned,
    addField: () => fields.set([...fields.value, { id: String(++nextRowId), field: '', order: 1 }]),
    removeField: (id: string) => {
      if (fields.value.length > 1) fields.set(fields.value.filter((field) => field.id !== id));
    },
    updateFieldName: (id: string, value: string) =>
      fields.set(
        fields.value.map((field) => (field.id === id ? { ...field, field: value } : field))
      ),
    toggleFieldOrder: (id: string) =>
      fields.set(
        fields.value.map((field) =>
          field.id === id ? { ...field, order: field.order === 1 ? -1 : 1 } : field
        )
      ),
    move: (index: number, delta: -1 | 1) => {
      const list = [...fields.value];
      const a = list[index];
      const b = list[index + delta];
      if (a === undefined || b === undefined) return;
      list[index] = b;
      list[index + delta] = a;
      fields.set(list);
    },
    indexName,
    name,
    autoName,
    setName: (value: string) => {
      nameTouched.set(true);
      indexName.set(value);
    },
    unique,
    where,
    method,
    methods: METHODS,
    include,
    concurrently,
    skipType,
    setSkipType: (type: string) => {
      skipType.set(type);
      skipTypeParameters.set(skipDefault(type));
    },
    skipTypeParameters,
    granularity,
    granularityMax: SKIP_GRANULARITY_MAX,
    buildExisting,
    design,
    dialog,
    running,
    buildSent,
    factsLoaded,
    setConcurrently: (value: boolean) => {
      concurrentlyTouched = true;
      concurrently.set(value);
    },
    /**
     * A method keeps only the options it takes: Unique and an order are B-tree's,
     * and INCLUDE is not hash's, GIN's or BRIN's. A hidden value never blocks Create.
     */
    setMethod: (next: PostgresqlIndexMethod) => {
      method.set(next);
      if (next !== 'btree') {
        unique.set(false);
        fields.set(fields.value.map((field) => ({ ...field, order: 1 as const })));
      }
      if (next === 'hash' || next === 'gin' || next === 'brin') include.set('');
    },
    submit,
    stop: () => {
      if (materializeId === null) {
        dialog.stop();
        return;
      }
      buildStopped = true;
      if (buildSent.peek()) void cancelSqlDesignAction(ctx.deps, materializeId);
    }
  };
}
