/**
 * The data-generator modal. `fields` is a `computed` of the user's edits over `seedFields`, so an
 * empty tree is a real state. The preview is a debounced cache over the enabled fields. With `sql`
 * it generates into a SQL table (`generateDataModal.sql.ts`).
 */
import {
  computed,
  createCache,
  createField,
  createMutation,
  createQuery,
  debounced,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { anyProfileName, connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { dbSchemasQuery } from '@renderer/data/queries/connections/connectionTree';
import { coveredLongTask } from '@renderer/workspace/modals/coveredLongTask';
import type { SqlGenerateSource } from '@shared/providers/sql/sqlGenerate';
import type { FieldNode, SchemaField } from '@shared/types';
import {
  countEnabledFields,
  createFieldNode,
  deleteFieldRecursive,
  schemaToFieldNodes,
  updateFieldsRecursive
} from './generateDataModal.helpers';
import { type SqlPreviewInput, sqlGeneratePart } from './generateDataModal.sql';
import type { GenerateDataModalProps } from './generateDataModal.types';

export type GenerateDataControllerProps = GenerateDataModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/** What a cover keeps of the window. */
interface GenerateKept {
  count: string;
  fields: FieldNode[] | null;
  expanded: string[] | null;
  /** A SQL table's sources the user chose, by column. */
  sources: [string, SqlGenerateSource][] | null;
}

/** What the preview is made from: MongoDB's enabled fields, or a SQL table's fields. */
type PreviewInput = { sql: SqlPreviewInput } | { mongodb: FieldNode[] };

/** Past this many top-level fields the tree opens collapsed, since the form stops fitting. */
const EXPAND_ALL_MAX_FIELDS = 8;

/** How long the field tree must sit still before the preview is re-requested. */
const PREVIEW_DEBOUNCE_MS = 800;
/** Two documents is enough to show shape and variation. */
const PREVIEW_COUNT = 2;

const MAX_DOCUMENTS = 100000;

/** Stable empty default so an unloaded schemas query never re-mints `seedFields`' ids. */
const NO_FIELDS: SchemaField[] = [];

export const generateDataController = defineController(
  (ctx, props: GenerateDataControllerProps) => {
    const { connectionId, dbName, collectionName, modalId, sql } = props;

    const covered = coveredLongTask<GenerateKept>(ctx, {
      modalId,
      description: 'Generating...',
      onClose: () => ctx.deps.modals.close(modalId)
    });
    const { restored, task } = covered;

    const documentCount = createField<string>(ctx, restored?.count ?? '100');

    /** A SQL table's columns, preview and run; null for a MongoDB collection. */
    const sqlPart = sql
      ? sqlGeneratePart(ctx, {
          connectionId,
          locator: sql.locator,
          clearNull: (nodeId) => {
            const node = fields.peek().find((field) => field.id === nodeId);
            if (node && node.nullProbability > 0) updateField(nodeId, { nullProbability: 0 });
          },
          restoredSources: restored?.sources ?? undefined
        })
      : null;
    // A refused start after a cover shows its note in the rebuilt window.
    if (sqlPart) covered.onStartRefused(sqlPart.noteRefusal);

    /** `structuralShare` keeps the reference, so `seedFields` does not re-mint node ids. */
    const schemasSub = sqlPart
      ? null
      : createQuery(ctx, dbSchemasQuery, () => [connectionId, dbName] as [string, string]);

    /** The breadcrumb's connection label; a SQL table's profile is no MongoDB profile. */
    const connectionName = sqlPart
      ? anyProfileName(ctx, connectionId)
      : connectionRead(ctx, connectionId).connectionName;
    const collectionSchema = computed<SchemaField[]>(
      () =>
        schemasSub?.data.value?.find((s) => s.collectionName === collectionName)?.schema?.fields ??
        NO_FIELDS
    );
    /** Paths a unique index covers take sequence values, to avoid E11000. */
    const uniqueFieldPaths = computed<ReadonlySet<string>>(() => {
      const collection = schemasSub?.data.value?.find((s) => s.collectionName === collectionName);
      const paths = new Set<string>();
      for (const index of collection?.indexes ?? []) {
        if (!index.unique) continue;
        for (const key of Object.keys(index.keys ?? {})) paths.add(key);
      }
      return paths;
    });

    /** `null` until the user's first edit — see the header. */
    const fieldOverrides = signal<FieldNode[] | null>(restored?.fields ?? null);
    /** `null` until the user's first expand/collapse. */
    const expandedOverrides = signal<ReadonlySet<string> | null>(
      restored?.expanded ? new Set(restored.expanded) : null
    );

    // A `computed`, so node ids are minted once per schema change.
    const seedFields = computed(() =>
      sqlPart
        ? sqlPart.seedFields.value
        : schemaToFieldNodes(collectionSchema.value, uniqueFieldPaths.value)
    );

    const fields = computed(() => fieldOverrides.value ?? seedFields.value);

    const expandedNodes = computed<Set<string>>(() => {
      const explicit = expandedOverrides.value;
      if (explicit !== null) return new Set(explicit);
      // Top-level nodes open only while the tree is small.
      const seeded = seedFields.value;
      if (seeded.length > EXPAND_ALL_MAX_FIELDS) return new Set<string>();
      return new Set(seeded.map((node) => node.id));
    });

    const enabledCount = computed(() => countEnabledFields(fields.value));

    /** What gets sent — top level only, children ride inside their parent. */
    const enabledFields = computed(() => fields.value.filter((field) => field.enabled));

    /** SQL sends every column, since the check reads which are off; all inputs are in the key. */
    const previewSource = computed<PreviewInput>(() =>
      sqlPart ? { sql: sqlPart.previewInputOf(fields.value) } : { mongodb: enabledFields.value }
    );
    const debouncedInput = debounced(previewSource, PREVIEW_DEBOUNCE_MS);
    ctx.onDispose(() => debouncedInput.dispose());

    const preview = createCache(
      ctx,
      async ({ signal }) => {
        const input = debouncedInput.value;
        if ('sql' in input) {
          // No enabled fields is not an error and not worth a round trip.
          if (!input.sql.fields.some((field) => field.node.enabled)) return [] as unknown[];
          // A problem is shown beside the fields; the sidecar would refuse the same preview.
          if (!sqlPart || sqlPart.previewProblemOf(input.sql, PREVIEW_COUNT) !== null) {
            return [] as unknown[];
          }
          return sqlPart.previewRows(input.sql, PREVIEW_COUNT, signal);
        }
        const fieldsToPreview = input.mongodb;
        if (!fieldsToPreview.some((field) => field.enabled)) return [] as unknown[];
        const result = await ctx.deps.trpc.generate.generatePreviewV2.mutate(
          { count: PREVIEW_COUNT, documentConfig: { fields: fieldsToPreview } },
          { signal }
        );
        return result.documents as unknown[];
      },
      {
        key: () => [JSON.stringify(debouncedInput.value)],
        // Never serve Faker output stale.
        staleTime: 0
      }
    );

    const previewError = computed(() =>
      preview.error.value === undefined
        ? null
        : errorMessage(preview.error.value, 'Failed to generate preview')
    );

    const previewDocs = computed<unknown[]>(() =>
      // Cleared on failure or a changed table, so old documents never look current.
      previewError.value === null && sqlPart?.tableChanged.value !== true
        ? (preview.data.value ?? [])
        : []
    );

    const generate = createMutation(ctx, {
      id: 'generate.generateDataV2',
      // A cover disposes the controller, but the rebuilt window waits for this answer.
      detached: true,
      mutate: (
        vars: {
          connectionId: string;
          dbName: string;
          collectionName: string;
          operationId: string;
          count: number;
          documentConfig: { fields: FieldNode[] };
        },
        { signal }
      ) => ctx.deps.trpc.generate.generateDataV2.mutate(vars, { signal })
    });

    covered.keepForm(() => ({
      count: documentCount.peek(),
      fields: fieldOverrides.peek(),
      expanded: expandedOverrides.peek() === null ? null : [...(expandedOverrides.peek() ?? [])],
      sources: sqlPart ? sqlPart.keptSources() : null
    }));

    /** Start sends the fields it had at the click. */
    const inputsLocked = computed(() => task.isRunning.value || sqlPart?.starting.value === true);

    function addField(parentId?: string, insertInArray?: boolean): void {
      if (inputsLocked.peek()) return;
      const newField = createFieldNode('newField', 'string');

      if (parentId === undefined) {
        fieldOverrides.set([...fields.value, newField]);
      } else {
        fieldOverrides.set(
          updateFieldsRecursive(fields.value, parentId, (node) => {
            if (insertInArray && node.arrayConfig) {
              return {
                ...node,
                arrayConfig: {
                  ...node.arrayConfig,
                  elementChildren: [...(node.arrayConfig.elementChildren || []), newField]
                }
              };
            }
            if (node.children) {
              return { ...node, children: [...node.children, newField] };
            }
            return node;
          })
        );
      }

      expandedOverrides.set(new Set([...expandedNodes.value, newField.id]));
    }

    function updateField(fieldId: string, updates: Partial<FieldNode>): void {
      if (inputsLocked.peek()) return;
      fieldOverrides.set(
        updateFieldsRecursive(fields.value, fieldId, (node) => ({ ...node, ...updates }))
      );
    }

    function deleteField(fieldId: string): void {
      if (inputsLocked.peek()) return;
      fieldOverrides.set(deleteFieldRecursive(fields.value, fieldId));
      const next = new Set(expandedNodes.value);
      next.delete(fieldId);
      expandedOverrides.set(next);
    }

    function toggleExpanded(fieldId: string): void {
      const next = new Set(expandedNodes.value);
      if (!next.delete(fieldId)) next.add(fieldId);
      expandedOverrides.set(next);
    }

    async function handleCopyPreview(): Promise<void> {
      try {
        await ctx.deps.clipboard.writeText(JSON.stringify(previewDocs.value, null, 2));
        ctx.deps.toast.success('Copied to clipboard');
      } catch {
        ctx.deps.toast.error('Failed to copy to clipboard');
      }
    }

    /** After a cover disposes this controller, the rebuilt window follows the run. */
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    async function handleGenerate(): Promise<void> {
      // A run goes, or a review is open: its footer has no Generate, and a call starts nothing.
      if (inputsLocked.peek()) return;
      const count = Number.parseInt(documentCount.value, 10);
      if (Number.isNaN(count) || count < 1 || count > MAX_DOCUMENTS) {
        ctx.deps.toast.error('Please enter a valid document count (1-100,000)');
        return;
      }

      const fieldsToGenerate = enabledFields.value;
      if (fieldsToGenerate.length === 0) {
        ctx.deps.toast.error('Please enable at least one field');
        return;
      }

      if (sqlPart) {
        await sqlPart.start(task, fields, count);
        return;
      }

      const operationId = task.start('Starting data generation...');

      try {
        await task.sent(
          generate.run({
            connectionId,
            dbName,
            collectionName,
            operationId,
            count,
            documentConfig: { fields: fieldsToGenerate }
          })
        );
      } catch (err) {
        // The request is detached, so a refusal after a cover is real: say it.
        ctx.deps.log.error('Data generation failed', err);
        ctx.deps.toast.error('Generation failed', { detail: errorMessage(err, 'Unknown error') });
        if (disposed) return;
        // Modal stays open so the field tree can be corrected.
        task.reset();
      }
    }

    return {
      connectionId,
      connectionName,
      dbName,
      collectionName,
      modalId,
      closeModal: (id: string) => ctx.deps.modals.close(id),

      sqlPart,
      sqlProblem: computed(() => {
        if (!sqlPart) return null;
        const count = Number.parseInt(documentCount.value, 10);
        return sqlPart.problemOf(fields.value, Number.isNaN(count) ? 0 : count);
      }),
      sqlNotes: computed(() => (sqlPart ? sqlPart.notesOf(fields.value) : [])),

      documentCount,

      collectionSchema,
      fields,
      expandedNodes,
      enabledCount,
      addField,
      updateField,
      deleteField,
      toggleExpanded,

      previewDocs,
      previewLoading: preview.isFetching,
      previewError,
      handleCopyPreview,

      isGenerating: task.isRunning,
      inputsLocked,
      generateProgress: task.progress,
      handleGenerate,
      cancel: task.cancel
    };
  }
);
