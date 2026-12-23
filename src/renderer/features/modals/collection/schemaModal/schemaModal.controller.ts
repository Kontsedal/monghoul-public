/**
 * The Schema modal: one collection's stored schema, its analysis and the user's curation.
 *
 * - The schema is the stored copy (`dbSchemasQuery`), overridden by this modal's last analysis or
 *   curation answer (`analyzed`), so a result shows before the tree refetches.
 * - The curation is `getSchemaCuration`, overridden by the last `editSchemaCuration` answer. No
 *   Save button: each edit is one call that the store applies, so two concurrent edits are both
 *   kept.
 *
 * `longTask()` gives the poll, progress and running flag. `analyzeSchema` resolves with the schema,
 * so this awaits it and calls `task.reset()`. `task.cancel()` is unused: the view shows
 * "Cancelling…" from `isCancelPending`. A cancelled analysis is silent, and the previous schema
 * stays on screen while one runs.
 */

import {
  computed,
  createField,
  createMutation,
  createQuery,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { anyProfileName, anyProfileOf, connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { catalogDescriptionsQuery } from '@renderer/data/queries/catalog/providerCatalog';
import {
  dbSchemasQuery,
  schemaCurationQuery
} from '@renderer/data/queries/connections/connectionTree';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { sqlSchemaMemory } from '@renderer/data/queries/sqlSchemaMemory';
import { getSchemaSampleSizeQuery } from '@renderer/data/queries/uiState';
import { longTask } from '@renderer/workspace/longTask';
import { defaultCuration, dotPath, fieldsWithValues, projectSchema } from '@shared/schemaCuration';
import { countSinceAnalysis, schemaFreshness, summarizeSchema } from '@shared/schemaSummary';
import type {
  CollectionSchema,
  SchemaCuration,
  SchemaCurationEdit,
  SchemaRules
} from '@shared/types';
import { isCancellation, MANUAL_MIN_SAMPLE } from './schemaModal.helpers';
import type { FieldFilter, SchemaModalProps, SchemaTab } from './schemaModal.types';

export type SchemaModalControllerProps = SchemaModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

export const schemaModalController = defineController((ctx, props: SchemaModalControllerProps) => {
  const { connectionId, dbName, collectionName, modalId, sql } = props;
  const ref = { connectionId, dbName, collectionName };

  const { connection, connectionName: mongoName } = connectionRead(ctx, connectionId);
  // A SQL table's profile is no MongoDB profile: its name comes from every engine's.
  const connectionName = sql ? anyProfileName(ctx, connectionId) : mongoName;
  // A SQL answer is kept for the profile's revision it was made at.
  const sqlProfile = anyProfileOf(ctx, connectionId);
  /**
   * The collection's description, from its database's descriptions: it
   * says whether a schema is stored, and carries the size the freshness counts from.
   */
  const detailsSub = createQuery(ctx, catalogDescriptionsQuery, {
    key: () => [connectionId, dbName] as [string, string | null],
    // A SQL table has no MongoDB description, curation or stored schema.
    enabled: () => !sql
  });
  const description = computed(() => {
    const found = detailsSub.data.value?.items.find(
      (d) => d.kind === 'collection' && d.locator.collection === collectionName
    );
    return found?.kind === 'collection' ? found : undefined;
  });
  /** Set by an analysis or a curation edit; `null` means "show what is stored". */
  const analyzed = signal<CollectionSchema | null>(null);
  /**
   * The profile revision a SQL analysis read at. The modal shows that answer only while the
   * profile is still at it, so an edit during the analysis hides it.
   */
  const analyzedAt = signal<number | undefined>(undefined);
  /**
   * A SQL answer gets MongoDB's default rules, which give a categorical column its values; the
   * sidecar's MongoDB schema is projected already.
   */
  const schema = computed(() => {
    const own =
      sql && analyzedAt.value !== sqlProfile.value?.configRevision ? null : analyzed.value;
    const current = own ?? storedSchema.value;
    return current && sql ? projectSchema(current, defaultCuration()) : current;
  });

  const curationSub = createQuery(ctx, schemaCurationQuery, {
    key: () => [connectionId, dbName, collectionName] as [string, string, string],
    enabled: () => !sql
  });
  const curationOverride = signal<SchemaCuration | null>(null);
  const curation = computed<SchemaCuration>(
    () => curationOverride.value ?? curationSub.data.value ?? defaultCuration()
  );

  /**
   * The stored schema and the indexes, from `getDbSchemas`, which the editor's autocomplete
   * already holds. `getDbSchemas` answers an empty schema for a collection with none, so the
   * description decides whether one is stored.
   */
  const dbSchemasSub = createQuery(ctx, dbSchemasQuery, {
    key: () => [connectionId, dbName] as [string, string],
    enabled: () => !sql
  });
  const storedSchema = computed<CollectionSchema | null>(() => {
    // A SQL table's last answer in this session.
    if (sql)
      return sqlSchemaMemory.get(connectionId, sql.locator, sqlProfile.value?.configRevision);
    if (!description.value?.schema) return null;
    return (
      dbSchemasSub.data.value?.find((entry) => entry.collectionName === collectionName)?.schema ??
      null
    );
  });
  const indexes = computed(
    () => dbSchemasSub.data.value?.find((entry) => entry.collectionName === collectionName)?.indexes
  );
  const indexesByPath = computed(() => {
    const byPath = new Map<string, string[]>();
    for (const index of indexes.value ?? []) {
      for (const key of Object.keys(index.keys))
        byPath.set(key, [...(byPath.get(key) ?? []), index.name]);
    }
    return byPath;
  });
  const indexKeys = computed(() => indexes.value?.map((index) => ({ keys: index.keys })));

  const summary = computed(() => {
    const current = schema.value;
    return current && current.fields.length > 0 ? summarizeSchema(current, indexKeys.value) : null;
  });
  const freshness = computed(() => {
    const current = schema.value;
    if (!current) return { reason: null, refreshDue: false };
    const documentCount = countSinceAnalysis(current, description.value?.stats ?? undefined);
    return schemaFreshness(current, {
      now: ctx.deps.now(),
      ...(documentCount !== undefined ? { documentCount } : {})
    });
  });

  /**
   * The size the next analysis samples. Absent a pick, the Settings value (the connection's
   * override first), floored at `MANUAL_MIN_SAMPLE`.
   */
  const settingSub = createQuery(ctx, getSchemaSampleSizeQuery, { key: () => [] });
  const pickedSize = signal<number | null>(null);
  const sampleSize = computed(() => {
    const setting = connection.value?.schemaSampleSize ?? settingSub.data.value ?? 50;
    return pickedSize.value ?? Math.max(MANUAL_MIN_SAMPLE, setting);
  });

  const tab = signal<SchemaTab>('fields');
  const searchTerm = createField<string>(ctx, '');
  const filter = signal<FieldFilter>('all');

  const rulesEdit = signal<SchemaRules | null>(null);
  const rulesDraft = computed<SchemaRules>(() => rulesEdit.value ?? curation.value.rules);
  const rulesPreview = computed(() => {
    const current = schema.value;
    if (current?.version !== 2) return null;
    const saved = fieldsWithValues(current, curation.value);
    const draft = fieldsWithValues(current, { ...curation.value, rules: rulesDraft.value });
    const savedKeys = new Set(saved.paths.map((path) => dotPath(path)));
    const draftKeys = new Set(draft.paths.map((path) => dotPath(path)));
    return {
      count: draft.count,
      current: saved.count,
      added: [...draftKeys].filter((path) => !savedKeys.has(path)),
      removed: [...savedKeys].filter((path) => !draftKeys.has(path))
    };
  });

  /**
   * Read once: whether a query editor has had focus, which "Insert into query" needs. A SQL
   * column's name is no MongoDB path, so a SQL analysis offers no insert.
   */
  const canInsert = !sql && ctx.deps.editorBuffer.hasInsertTarget();

  const task = longTask(ctx);

  const analyze = createMutation(ctx, {
    id: 'connectionTree.analyzeSchema',
    mutate: (
      vars: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        sampleSize: number;
        operationId: string;
        origin: 'modal';
      },
      { signal }
    ) => ctx.deps.trpc.connectionTree.analyzeSchema.mutate(vars, { signal })
  });

  /** A SQL table's analysis: the sidecar samples the table and answers the schema. */
  const sqlAnalyze = createMutation(ctx, {
    id: 'sqlSchema.analyze',
    mutate: (vars: Parameters<typeof ctx.deps.trpc.sqlSchema.analyze.mutate>[0], { signal }) =>
      ctx.deps.trpc.sqlSchema.analyze.mutate(vars, { signal })
  });

  const editMutation = createMutation(ctx, {
    id: 'connectionTree.editSchemaCuration',
    mutate: (
      vars: {
        connectionId: string;
        dbName: string;
        collectionName: string;
        edit: SchemaCurationEdit;
      },
      { signal }
    ) => ctx.deps.trpc.connectionTree.editSchemaCuration.mutate(vars, { signal })
  });

  const cancelTask = createMutation(ctx, {
    id: 'operations.cancelTask',
    mutate: (vars: { operationId: string }, { signal }) =>
      ctx.deps.trpc.operations.cancelTask.mutate(vars, { signal })
  });

  /** Both places the stored schema is re-read from. */
  async function refreshSchemaCaches(): Promise<void> {
    // The database's descriptions feed the sidebar's schema row and say a schema is stored;
    // `getDbSchemas` feeds this modal's `storedSchema`, the editor's autocomplete and the two
    // other modals that read a schema.
    await bindFor(ctx.deps.trpc, catalogDescriptionsQuery).invalidate(connectionId, dbName);
    await bindFor(ctx.deps.trpc, dbSchemasQuery).invalidate(connectionId, dbName);
  }

  async function handleAnalyze(): Promise<void> {
    const operationId = task.start('Starting analysis...');
    try {
      if (sql) {
        // The revision the analysis reads at: a profile edit while it runs keeps the answer with
        // the old revision, so the edited profile never shows it.
        const revision = sqlProfile.peek()?.configRevision;
        const result = await sqlAnalyze.run({
          connectionId,
          locator: sql.locator,
          sampleSize: sampleSize.value,
          operationId
        });
        if (revision !== undefined)
          sqlSchemaMemory.set(connectionId, sql.locator, revision, result);
        analyzedAt.set(revision);
        analyzed.set(result);
        return;
      }
      const result = await analyze.run({
        ...ref,
        sampleSize: sampleSize.value,
        operationId,
        origin: 'modal'
      });
      analyzed.set(result);
      await refreshSchemaCaches();
    } catch (err) {
      const message = errorMessage(err, 'Schema analysis failed');
      if (!isCancellation(message)) {
        ctx.deps.log.error('Schema analysis failed', err);
        ctx.deps.toast.error('Analysis failed', { detail: message });
      }
    } finally {
      task.reset();
    }
  }

  async function handleCancel(): Promise<void> {
    const operationId = task.operationId.value;
    if (operationId === null) return;
    try {
      await cancelTask.run({ operationId });
    } catch {
      // Ignored: the analysis itself reports the outcome.
    }
  }

  async function editCuration(edit: SchemaCurationEdit): Promise<void> {
    // A SQL analysis has no curation: the view offers no edit.
    if (sql) return;
    try {
      const result = await editMutation.run({ ...ref, edit });
      curationOverride.set(result.curation);
      if (result.schema) analyzed.set(result.schema);
      if (edit.kind === 'setRules' || edit.kind === 'reset') rulesEdit.set(null);
      await Promise.all([
        refreshSchemaCaches(),
        bindFor(ctx.deps.trpc, schemaCurationQuery).invalidate(connectionId, dbName, collectionName)
      ]);
    } catch (err) {
      ctx.deps.log.error('Failed to save a schema curation edit', err);
      ctx.deps.toast.error('Could not save the change', {
        detail: errorMessage(err, 'Unknown error')
      });
    }
  }

  function commitRules(): void {
    const draft = rulesEdit.value;
    if (!draft) return;
    const saved = curation.value.rules;
    const same = (Object.keys(draft) as (keyof SchemaRules)[]).every(
      (key) => draft[key] === saved[key]
    );
    if (same) {
      rulesEdit.set(null);
      return;
    }
    void editCuration({ kind: 'setRules', rules: draft });
  }

  async function handleCopySchema(): Promise<void> {
    const current = schema.value;
    if (!current) return;
    try {
      await ctx.deps.clipboard.writeText(JSON.stringify(current, null, 2));
      ctx.deps.toast.success('Schema copied to clipboard');
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  async function copyPath(path: readonly string[]): Promise<void> {
    try {
      await ctx.deps.clipboard.writeText(dotPath(path));
      ctx.deps.toast.success(`Copied ${dotPath(path)}`);
    } catch {
      ctx.deps.toast.error('Failed to copy to clipboard');
    }
  }

  function insertPath(path: readonly string[]): void {
    if (ctx.deps.editorBuffer.insertAtCursor(dotPath(path))) {
      ctx.deps.modals.close(modalId);
    } else {
      ctx.deps.toast.info('Open a query tab first, then insert the field there');
    }
  }

  return {
    sqlEngine: sql?.locator.providerId ?? null,
    connectionId,
    connectionName,
    dbName,
    collectionName,
    modalId,
    closeModal: (id: string) => ctx.deps.modals.close(id),

    sampleSize,
    setSampleSize: (value: number) => pickedSize.set(value),

    storedSchema,
    schema,
    curation,
    summary,
    freshness,
    indexesByPath,

    isAnalyzing: task.isRunning,
    analysisProgress: task.progress,
    isCancelPending: cancelTask.isPending,
    handleAnalyze,
    handleCancel,

    tab,
    searchTerm,
    filter,

    editCuration,
    isSavingCuration: editMutation.isPending,
    rulesDraft,
    setRulesDraft: (update: (previous: SchemaRules) => SchemaRules) =>
      rulesEdit.set(update(rulesDraft.value)),
    commitRules,
    rulesPreview,

    handleCopySchema,
    copyPath,
    insertPath,
    canInsert
  };
});
