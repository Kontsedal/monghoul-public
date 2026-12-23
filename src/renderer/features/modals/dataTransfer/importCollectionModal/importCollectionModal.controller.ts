/**
 * The import-collection modal (one file → one new collection).
 *
 * Nearly identical to `ImportIntoCollectionModal` — same three format-routed mutations, same
 * file-picker format sniffing. One thing differs: **the collection name is auto-filled from the
 * file name**, but only while the user has not typed one.
 *
 * A cover keeps the form and the run (`coveredLongTask`): the modal built again shows the
 * same file, name and options, and follows the import its earlier controller started.
 */
import {
  computed,
  createField,
  createMutation,
  defineController,
  signal
} from '@kontsedal/olas-core';
import { connectionRead } from '@renderer/data/connectionReads';
import { errorMessage } from '@renderer/data/mutations';
import {
  detectFileFormat,
  extractCollectionName,
  hasExtension
} from '@renderer/features/modals/dataTransfer/fileFormats';
import {
  type ImportFormState,
  importForm
} from '@renderer/features/modals/dataTransfer/forms/importForm';
import type { FileDialogType } from '@renderer/platform/services/platform';
import { adminProtection } from '@renderer/utils/writeProtection';
import { coveredLongTask } from '@renderer/workspace/modals/coveredLongTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';
import type { ImportCollectionModalProps } from './importCollectionModal.types';

export type ImportCollectionControllerProps = ImportCollectionModalProps & {
  /** From the modal system's context; a controller can't read it itself. */
  modalId: string;
};

const FORMAT_TO_FILE_TYPE: Record<ImportFormat, FileDialogType> = {
  json: 'json',
  csv: 'csv',
  excel: 'excel'
};

/** What a cover keeps of the modal. */
interface ImportCollectionKept {
  filePath: string;
  grant: string;
  collectionName: string;
  options: ImportFormState;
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

export const importCollectionController = defineController(
  (ctx, props: ImportCollectionControllerProps) => {
    const { connectionId, dbName, modalId } = props;

    const covered = coveredLongTask<ImportCollectionKept>(ctx, {
      modalId,
      description: 'Importing...',
      onClose: () => ctx.deps.modals.close(modalId)
    });
    const { restored, task } = covered;

    const filePath = createField<string>(ctx, restored?.filePath ?? '');
    /** The grant the host's open dialog got for `filePath`. */
    const fileGrant = signal(restored?.grant ?? '');
    const collectionName = createField<string>(ctx, restored?.collectionName ?? '');
    const form = importForm();
    if (restored) form.apply(restored.options);
    covered.keepForm(() => ({
      filePath: filePath.peek(),
      grant: fileGrant.peek(),
      collectionName: collectionName.peek(),
      options: form.state.peek()
    }));

    /** The breadcrumb's connection label. */
    const { connection, connectionName } = connectionRead(ctx, connectionId);

    const canImport = computed(() => filePath.value !== '' && collectionName.value !== '');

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

    async function browseFile(): Promise<void> {
      const picked = await ctx.deps.dialog.openFileGrant(FORMAT_TO_FILE_TYPE[form.format.value]);
      if (picked === null) return;
      const selected = picked.path;
      const detected = detectFileFormat(selected);
      fileGrant.set(picked.grant);

      filePath.set(selected);

      if (detected) {
        form.format.set(detected);
        if (hasExtension(selected, '.tsv')) form.csvDelimiter.set('\t');
      }
      // Suggest a name, but never overwrite one the user typed.
      if (collectionName.value === '') {
        collectionName.set(extractCollectionName(selected));
      }
    }

    function onFormatChange(value: string): void {
      form.format.set(value as ImportFormat);
    }

    /**
     * A cover disposes this controller while the job it started runs on in the operations footer.
     * After that the catch leaves the task alone: the window built again follows the run.
     */
    let disposed = false;
    ctx.onDispose(() => {
      disposed = true;
    });

    async function handleImport(): Promise<void> {
      // A run goes: its footer has no Start, and a call starts nothing.
      if (task.isRunning.peek()) return;
      if (filePath.value === '' || fileGrant.value === '') {
        ctx.deps.toast.error('Please select a file to import');
        return;
      }
      if (collectionName.value === '') {
        ctx.deps.toast.error('Please enter a collection name');
        return;
      }

      const options = form.state.value;

      // See the note on the same guard in `importIntoCollectionModal`. It applies here too:
      // the name is typed by hand, so it can well be one that already holds data.
      const protection =
        options.writeStrategy === 'drop-insert'
          ? adminProtection(connection.peek(), dbName, collectionName.value)
          : undefined;
      if (protection?.bypass) {
        const confirmed = await ctx.deps.confirm.ask({
          title: 'Replace Collection Contents',
          message: `Every document in "${collectionName.value}" will be deleted before the file is imported. Continue anyway?`,
          confirmLabel: 'Replace Anyway',
          ...protection.confirmProps
        });
        if (!confirmed) return;
      }

      const operationId = task.start('Starting import...');
      const base: ImportVars = {
        connectionId,
        dbName,
        collectionName: collectionName.value,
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
        // The request is detached, so a refusal after a cover is real: say it.
        ctx.deps.log.error('Collection import failed', err);
        ctx.deps.toast.error('Import failed', { detail: errorMessage(err, 'Unknown error') });
        if (disposed) return;
        // Modal stays open so the file, name or options can be corrected.
        task.reset();
      }
    }

    return {
      connectionId,
      connectionName,
      dbName,
      modalId,
      filePath,
      collectionName,
      form,
      canImport,
      isImporting: task.isRunning,
      importProgress: task.progress,
      cancel: task.cancel,
      browseFile,
      onFormatChange,
      handleImport,
      closeModal: (id: string) => ctx.deps.modals.close(id)
    };
  }
);
