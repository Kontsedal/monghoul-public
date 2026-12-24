/**
 * The export and copy-collection modal. Two clears live in handlers rather than effects: a
 * destination change clears the file path (after the guards, so a refused change keeps it), and a
 * compression toggle clears the picked file, because the file grant covers the exact path; a toggle
 * to the same value keeps it.
 *
 * Quirks: `canExport` compares raw strings, so a name of spaces enables the button, and `limit`
 * goes through `Number.parseInt` unguarded, so non-numeric text reaches the server as `NaN`.
 */
import { computed, createField, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { anyProfileName, connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { catalogListQuery } from '@renderer/data/queries/catalog/providerCatalog';
import { exportForm } from '@renderer/features/modals/dataTransfer/forms/exportForm';
import type { SaveFileType } from '@renderer/platform/services/platform';
import { adminProtection } from '@renderer/utils/writeProtection';
import { longTask } from '@renderer/workspace/longTask';
import type { ExportDestination } from '@shared/types';
import { createExportMutations, type FileExportVars } from './exportCollectionModal.mutations';
import {
  redisExportFields,
  redisExportFileName,
  redisExportInput
} from './exportCollectionModal.redis';
import type { CopyWriteMode, ExportCollectionModalProps } from './exportCollectionModal.types';

export type ExportCollectionControllerProps = ExportCollectionModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/** The save dialog's file type. A copy into a collection picks no file. */
function saveFileTypeOf(destination: ExportDestination, compress: boolean): SaveFileType {
  if (destination === 'excel') return 'excel';
  if (destination === 'csv') return compress ? 'csv.gz' : 'csv';
  return compress ? 'json.gz' : 'json';
}

export const exportCollectionController = defineController(
  (ctx, props: ExportCollectionControllerProps) => {
    const { connectionId, dbName, collectionName, prefillTarget, modalId, sql, redis } = props;
    // A Redis database's Export keys: one JSON lines file, its own fields.
    const redisFields = redisExportFields(redis);

    const destination = signal<ExportDestination>(prefillTarget ? 'collection' : 'json');
    const filePath = createField<string>(ctx, '');
    /** The grant the host's save dialog got for `filePath`. */
    const fileGrant = signal('');
    const targetConnectionId = createField<string>(
      ctx,
      prefillTarget?.connectionId ?? connectionId
    );
    const targetDbName = createField<string>(ctx, prefillTarget?.dbName ?? dbName);
    const targetCollectionName = createField<string>(ctx, prefillTarget ? collectionName : '');
    const writeMode = signal<CopyWriteMode>('insert');
    const copyIndexes = signal(false);

    const form = exportForm();

    /**
     * `profilesQuery`, and three display projections over it: the breadcrumb label, the
     * target-connection options, and the target-database options for whichever target connection
     * is selected. The last one reads the `targetConnectionId` **field** inside the `computed`,
     * which is exactly its dependency.
     */
    const { connections, connectionName: mongoName } = connectionRead(ctx, connectionId);
    // A SQL table's or a Redis profile is no MongoDB profile: its name comes from every engine's.
    const connectionName = sql || redis ? anyProfileName(ctx, connectionId) : mongoName;
    const connectionOptions = computed(
      () => connections.value?.map((c) => ({ value: c.id, label: c.name })) ?? []
    );
    /** The target connection's cached database list. */
    const targetDatabasesSub = createQuery(ctx, catalogListQuery, {
      key: (): [string, string | null] => [targetConnectionId.value, null],
      enabled: () => targetConnectionId.value !== ''
    });
    const targetDatabaseOptions = computed(
      () =>
        targetDatabasesSub.data.value?.items.map((d) => ({ value: d.name, label: d.name })) ?? []
    );

    /**
     * A target database belongs to a target CONNECTION. Changing the connection would otherwise
     * leave the database name from the previous one in place: the `Select` then shows a value it
     * has no option for, and — because MongoDB creates a database on first write — the copy goes
     * ahead and makes one with that name on the target server.
     *
     * The reconcile only runs when there is a list to reconcile against: a connection whose
     * databases have never been synced answers `[]`, and clearing the field for that would throw
     * away a prefilled target the sidebar's own "Copy to…" put there.
     */
    ctx.effect(() => {
      const options = targetDatabaseOptions.value;
      if (options.length === 0) return;
      if (options.some((o) => o.value === targetDbName.peek())) return;
      targetDbName.set(options[0]!.value);
    });

    const canExport = computed(() =>
      redis
        ? filePath.value !== '' && redisFields.valid.value
        : destination.value === 'collection'
          ? targetCollectionName.value !== ''
          : filePath.value !== ''
    );

    const task = longTask(ctx, {
      onClose: () => ctx.deps.modals.close(modalId)
    });

    const writes = createExportMutations(ctx);

    function handleDestinationChange(value: string): void {
      if (value === destination.value) return;
      // A SQL table has no copy into a collection.
      if (value === 'collection' && sql) return;
      destination.set(value as ExportDestination);
      // See note 1 at the top.
      filePath.set('');
      fileGrant.set('');
    }

    function setCompress(value: boolean): void {
      if (value === form.compress.value) return;
      form.compress.set(value);
      // See note 2 at the top.
      filePath.set('');
      fileGrant.set('');
    }

    async function handleBrowseFile(): Promise<void> {
      if (redis) {
        const name = redisExportFileName(connectionName.peek() ?? '', redis.database);
        const picked = await ctx.deps.dialog.saveFileGrant('jsonl', name);
        if (picked === null) return;
        filePath.set(picked.path);
        fileGrant.set(picked.grant);
        return;
      }
      const selected = await ctx.deps.dialog.saveFileGrant(
        saveFileTypeOf(destination.value, form.compress.value),
        collectionName
      );
      if (selected === null) return;
      filePath.set(selected.path);
      fileGrant.set(selected.grant);
    }

    /**
     * A cover disposes this controller, and the dispose aborts a request in flight while the job
     * it started runs on in the operations footer. The catch then says nothing: no false failure.
     */
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    async function handleExport(): Promise<void> {
      // Validate BEFORE starting the task: with `task.start` first, submitting with no file
      // location — or no target collection name — flashes the progress bar on for a frame before
      // the error toast and the `reset()` that undoes it.
      if (destination.value === 'collection' && !targetCollectionName.value) {
        ctx.deps.toast.error('Please enter a target collection name');
        return;
      }
      if (destination.value !== 'collection' && (!filePath.value || !fileGrant.value)) {
        ctx.deps.toast.error('Please select a file location');
        return;
      }

      /** Set only once the user has answered the protection confirm below. */
      let bypassProtection: true | undefined;

      /*
       * The TARGET's write protection, asked before anything starts.
       *
       * A copy is a write into the target, and the sidecar refuses it on protected scope
       * (`export.exportToCollection`), so without this the user would get an error toast rather
       * than a question they can answer. The source is never
       * asked about: copying OUT of a protected connection is the recommended use of this
       * feature and writes nothing.
       */
      if (destination.value === 'collection') {
        const target = connections.peek()?.find((c) => c.id === targetConnectionId.value);
        const protection = adminProtection(target, targetDbName.value, targetCollectionName.value);
        if (protection.bypass) {
          const confirmed = await ctx.deps.confirm.ask({
            title: 'Copy Into a Protected Collection',
            message: `Copying "${collectionName}" into "${targetCollectionName.value}" writes to it. Continue anyway?`,
            confirmLabel: 'Copy Anyway',
            cancelLabel: 'Cancel',
            ...protection.confirmProps
          });
          if (!confirmed) return;
          bypassProtection = true;
        }
      }

      const operationId = task.start('Starting export...');

      try {
        const limit = form.limit.value ? Number.parseInt(form.limit.value, 10) : undefined;
        const filter = form.filter.value || undefined;

        if (destination.value === 'collection') {
          await writes.exportToCollection.run({
            sourceConnectionId: connectionId,
            sourceDbName: dbName,
            sourceCollectionName: collectionName,
            targetConnectionId: targetConnectionId.value,
            targetDbName: targetDbName.value,
            targetCollectionName: targetCollectionName.value,
            operationId,
            limit,
            filter,
            // Omitted at the default so the server keeps its own default.
            writeMode: writeMode.value !== 'insert' ? writeMode.value : undefined,
            copyIndexes: copyIndexes.value || undefined,
            ...(bypassProtection ? { bypassWriteProtection: bypassProtection } : {})
          });
          return;
        }

        if (redis) {
          await writes.exportRedisKeys.run(
            redisExportInput(
              redis,
              {
                pattern: redisFields.pattern.peek(),
                type: redisFields.type.peek(),
                maxKeys: redisFields.maxKeys.peek()
              },
              connectionId,
              fileGrant.value,
              operationId
            )
          );
          return;
        }

        if (sql) {
          const format =
            destination.value === 'excel' ? 'xlsx' : destination.value === 'csv' ? 'csv' : 'json';
          await writes.exportSqlTable.run({
            connectionId,
            locator: sql.locator,
            grant: fileGrant.value,
            operationId,
            format,
            // The sidecar takes a whole number from 1; other text exports every row.
            ...(limit !== undefined && Number.isSafeInteger(limit) && limit >= 1 ? { limit } : {}),
            ...(filter === undefined ? {} : { filter }),
            csvDelimiter: form.csvDelimiter.value as ',' | '\t' | ';' | '|',
            csvBom: form.csvBom.value,
            csvEscapeFormulas: form.csvEscapeFormulas.value,
            jsonFormat: form.jsonFormat.value,
            prettyPrint: form.prettyPrint.value,
            compress: form.compress.value
          });
          return;
        }

        const base: FileExportVars = {
          connectionId,
          dbName,
          collectionName,
          grant: fileGrant.value,
          operationId,
          limit,
          filter
        };

        switch (destination.value) {
          case 'csv':
            await writes.exportToCSV.run({
              ...base,
              csvDelimiter: form.csvDelimiter.value,
              csvFlattenArrays: form.csvFlattenArrays.value,
              csvBom: form.csvBom.value,
              csvEscapeFormulas: form.csvEscapeFormulas.value,
              compress: form.compress.value
            });
            break;
          case 'json':
            await writes.exportToJSON.run({
              ...base,
              ejsonMode: form.ejsonMode.value,
              jsonFormat: form.jsonFormat.value,
              prettyPrint: form.prettyPrint.value,
              compress: form.compress.value
            });
            break;
          case 'excel':
            await writes.exportToExcel.run(base);
            break;
        }
      } catch (err) {
        if (disposed) return;
        ctx.deps.log.error('Export failed', err);
        ctx.deps.toast.error('Export failed', { detail: errorMessage(err, 'Unknown error') });
        // Modal stays open so the destination can be corrected. The route may have redeemed the
        // single-use write grant before it failed, so the pick goes and the user picks again.
        filePath.set('');
        fileGrant.set('');
        task.reset();
      }
    }

    return {
      modalId,
      closeModal: (id: string) => ctx.deps.modals.close(id),
      prefillTarget,
      connectionId,
      connectionName,
      dbName,
      collectionName,
      sqlEngine: sql?.locator.providerId ?? null,
      redisDatabase: redis?.database ?? null,
      redisPattern: redisFields.pattern,
      redisType: redisFields.type,
      redisMaxKeys: redisFields.maxKeys,
      redisPatternError: redisFields.patternError,
      redisMaxKeysError: redisFields.maxKeysError,
      redisTypeError: redisFields.typeError,
      redisTypeOptions: redisFields.typeOptions,

      connectionOptions,
      targetDatabaseOptions,

      destination,
      handleDestinationChange,

      filePath,
      handleBrowseFile,

      targetConnectionId,
      targetDbName,
      targetCollectionName,
      writeMode,
      copyIndexes,
      toggleCopyIndexes: () => copyIndexes.set(!copyIndexes.value),

      ejsonMode: form.ejsonMode,
      jsonFormat: form.jsonFormat,
      prettyPrint: form.prettyPrint,
      // Read-only on purpose: `setCompress` also clears `filePath`, and handing
      // out the writable signal would be handing out a way to skip that.
      compress: computed(() => form.compress.value),
      setCompress,
      csvDelimiter: form.csvDelimiter,
      csvFlattenArrays: form.csvFlattenArrays,
      csvBom: form.csvBom,
      csvEscapeFormulas: form.csvEscapeFormulas,
      limit: form.limit,
      filter: form.filter,

      canExport,
      isExporting: task.isRunning,
      exportProgress: task.progress,
      handleExport,
      cancel: task.cancel
    };
  }
);
