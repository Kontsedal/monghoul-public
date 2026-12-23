/**
 * The import-into-collection modal, on `longTask()`.
 *
 * A cover keeps the window's form and its run (`coveredLongTask`): the window built again shows
 * the same file, options and map, and follows the import its earlier controller started.
 */
import {
  computed,
  createField,
  createMutation,
  defineController,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import { anyProfileName, connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import { detectFileFormat, hasExtension } from '@renderer/features/modals/dataTransfer/fileFormats';
import {
  type ImportFormState,
  importForm
} from '@renderer/features/modals/dataTransfer/forms/importForm';
import type { FileDialogType } from '@renderer/platform/services/platform';
import { adminProtection } from '@renderer/utils/writeProtection';
import { coveredLongTask } from '@renderer/workspace/modals/coveredLongTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';
import { type RedisImportKept, redisImportPart } from './importIntoCollectionModal.redis';
import { type SqlImportKept, sqlImportPart } from './importIntoCollectionModal.sql';
import type { ImportIntoCollectionModalProps } from './importIntoCollectionModal.types';

export type ImportIntoCollectionControllerProps = ImportIntoCollectionModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

/** The import formats and the file-dialog filters they map to. */
const FORMAT_TO_FILE_TYPE: Record<ImportFormat, FileDialogType> = {
  json: 'json',
  csv: 'csv',
  excel: 'excel'
};

/** What a cover keeps of the window: the file and its options, and the SQL part's map. */
interface ImportIntoCollectionKept {
  filePath: string;
  grant: string;
  options: ImportFormState;
  sql: SqlImportKept | null;
  redis: RedisImportKept | null;
}

interface ImportVars {
  connectionId: string;
  dbName: string;
  collectionName: string;
  grant: string;
  operationId: string;
  writeStrategy: WriteStrategy;
  stopOnError: boolean;
  typeInference: boolean;
  bypassWriteProtection?: true;
}

export const importIntoCollectionController = defineController(
  (ctx, props: ImportIntoCollectionControllerProps) => {
    const { connectionId, dbName, collectionName, modalId, sql, redis } = props;

    const covered = coveredLongTask<ImportIntoCollectionKept>(ctx, {
      modalId,
      description: 'Importing...',
      onClose: () => ctx.deps.modals.close(modalId)
    });
    const { restored, task } = covered;

    const filePath = createField<string>(ctx, restored?.filePath ?? '');
    /** The grant the host's open dialog got for `filePath`. */
    const fileGrant = signal(restored?.grant ?? '');
    const form = importForm();
    if (restored) form.apply(restored.options);

    /** The breadcrumb's connection label; a SQL table's profile is no MongoDB profile. */
    const { connection, connectionName: mongoName } = connectionRead(ctx, connectionId);
    const connectionName = sql || redis ? anyProfileName(ctx, connectionId) : mongoName;

    /** A SQL table's map and review; null for a MongoDB collection. */
    const sqlPart = sql
      ? sqlImportPart(ctx, {
          connectionId,
          locator: sql.locator,
          form,
          fileGrant,
          locked: (): boolean => inputsLocked.peek(),
          restored: restored?.sql ?? undefined
        })
      : null;

    /** A Redis database's file read and review; null for another engine. */
    const redisPart = redis
      ? redisImportPart(ctx, {
          connectionId,
          database: redis.database,
          form,
          fileGrant,
          restored: restored?.redis ?? undefined
        })
      : null;

    /**
     * The import runs, or a SQL table's review and confirm are open: the file, its options and the
     * map do not change, so Start sends what the click saw, as in Generate Data.
     */
    const inputsLocked: ReadSignal<boolean> = computed(
      () =>
        task.isRunning.value ||
        sqlPart?.starting.value === true ||
        redisPart?.starting.value === true
    );

    covered.keepForm(() => ({
      filePath: filePath.peek(),
      grant: fileGrant.peek(),
      options: form.state.peek(),
      sql: sqlPart?.kept() ?? null,
      redis: redisPart?.kept() ?? null
    }));

    const canImport = computed(() =>
      sqlPart
        ? filePath.value !== '' && sqlPart.canImport.value
        : redisPart
          ? filePath.value !== '' && redisPart.canImport.value
          : filePath.value !== ''
    );

    const importFromJSON = createMutation(ctx, {
      id: 'import.importFromJSON',
      // Detached: a cover disposes the controller, and the start request must still get its
      // answer, which the window built again waits for.
      detached: true,
      mutate: (vars: ImportVars, { signal }) =>
        ctx.deps.trpc.import.importFromJSON.mutate(vars, { signal })
    });
    const importFromExcel = createMutation(ctx, {
      id: 'import.importFromExcel',
      // Detached: a cover disposes the controller, and the start request must still get its
      // answer, which the window built again waits for.
      detached: true,
      mutate: (vars: ImportVars, { signal }) =>
        ctx.deps.trpc.import.importFromExcel.mutate(vars, { signal })
    });
    const importFromCSV = createMutation(ctx, {
      id: 'import.importFromCSV',
      // Detached: a cover disposes the controller, and the start request must still get its
      // answer, which the window built again waits for.
      detached: true,
      mutate: (vars: ImportVars & { csvDelimiter: string; csvHasHeader: boolean }, { signal }) =>
        ctx.deps.trpc.import.importFromCSV.mutate(vars, { signal })
    });

    /**
     * Picking a file re-derives the format from its extension, so choosing a `.csv` while the
     * format select says JSON corrects the select rather than failing the import. `.tsv`
     * additionally switches the delimiter to a tab.
     */
    async function browseFile(): Promise<void> {
      if (inputsLocked.peek()) return;
      // A Redis keys file is the JSON lines Export keys wrote.
      const picked = await ctx.deps.dialog.openFileGrant(
        redisPart ? 'jsonl' : FORMAT_TO_FILE_TYPE[form.format.value]
      );
      if (picked === null || inputsLocked.peek()) return;
      if (redisPart) {
        fileGrant.set(picked.grant);
        filePath.set(picked.path);
        return;
      }
      const selected = picked.path;
      const detected = detectFileFormat(selected);
      fileGrant.set(picked.grant);

      filePath.set(selected);
      if (detected) {
        form.format.set(detected);
        if (hasExtension(selected, '.tsv')) form.csvDelimiter.set('\t');
      }
    }

    function onFormatChange(value: string): void {
      if (inputsLocked.peek()) return;
      form.format.set(value as ImportFormat);
    }

    /** A setter that changes nothing while `inputsLocked` holds. */
    const unlessLocked =
      <T>(set: (value: T) => void) =>
      (value: T): void => {
        if (!inputsLocked.peek()) set(value);
      };

    async function handleImport(): Promise<void> {
      // A run goes, or a review is open: its footer has no Start, and a call starts nothing.
      if (inputsLocked.peek()) return;
      if (filePath.value === '' || fileGrant.value === '') {
        ctx.deps.toast.error('Please select a file to import');
        return;
      }
      if (sqlPart) {
        await sqlPart.start(task);
        return;
      }
      if (redisPart) {
        await redisPart.start(task);
        return;
      }

      const options = form.state.value;

      // Asked BEFORE the task starts, so a cancel leaves the modal exactly as it was. Only
      // `drop-insert` needs it: the other two strategies add or overwrite by `_id`, while this one
      // deletes every document in the target first.
      const protection =
        options.writeStrategy === 'drop-insert'
          ? adminProtection(connection.peek(), dbName, collectionName)
          : undefined;
      if (protection?.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Replace Collection Contents',
          message: `Every document in "${collectionName}" will be deleted before the file is imported. Continue anyway?`,
          confirmLabel: 'Replace Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      const operationId = task.start('Starting import...');
      const base: ImportVars = {
        connectionId,
        dbName,
        collectionName,
        grant: fileGrant.value,
        operationId,
        writeStrategy: options.writeStrategy,
        stopOnError: options.stopOnError,
        typeInference: options.typeInference,
        bypassWriteProtection: protection?.bypass
      };

      try {
        switch (options.format) {
          case 'csv':
            await task.sent(
              importFromCSV.run({
                ...base,
                csvDelimiter: options.csvDelimiter,
                csvHasHeader: options.csvHasHeader
              })
            );
            break;
          case 'json':
            await task.sent(importFromJSON.run(base));
            break;
          case 'excel':
            await task.sent(importFromExcel.run(base));
            break;
        }
      } catch (err) {
        ctx.deps.log.error('Import failed', err);
        ctx.deps.toast.error('Import failed', { detail: errorMessage(err, 'Unknown error') });
        // Modal stays open so the file or options can be corrected.
        task.reset();
      }
    }

    return {
      connectionId,
      connectionName,
      dbName,
      collectionName,
      modalId,
      filePath,
      form,
      canImport,
      isImporting: task.isRunning,
      importProgress: task.progress,
      cancel: task.cancel,
      inputsLocked,
      setFilePath: unlessLocked((value: string) => filePath.set(value)),
      setWriteStrategy: unlessLocked((value: WriteStrategy) => form.writeStrategy.set(value)),
      setStopOnError: unlessLocked((value: boolean) => form.stopOnError.set(value)),
      setTypeInference: unlessLocked((value: boolean) => form.typeInference.set(value)),
      setCsvDelimiter: unlessLocked((value: string) => form.csvDelimiter.set(value)),
      setCsvHasHeader: unlessLocked((value: boolean) => form.csvHasHeader.set(value)),
      browseFile,
      onFormatChange,
      handleImport,
      closeModal: (id: string) => ctx.deps.modals.close(id),
      sql: sqlPart,
      redis: redisPart
    };
  }
);
