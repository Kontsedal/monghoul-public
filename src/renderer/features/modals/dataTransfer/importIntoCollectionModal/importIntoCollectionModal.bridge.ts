/**
 * Unwraps `importIntoCollectionController`'s signals into the plain-value controller the view
 * expects. Holds **no** cache read — the breadcrumb label is a controller computed over the
 * controller's own `profilesQuery` subscription.
 */
import { type CtrlApi, signal } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { importIntoCollectionController } from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.controller';
import type {
  ImportIntoCollectionController,
  SqlImportColumnOption,
  SqlImportFieldRow
} from '@renderer/features/modals/dataTransfer/importIntoCollectionModal/importIntoCollectionModal.types';
import type { RedisImportPreview } from '@shared/providers/redis/redisKeysImport';
import { useMemo } from 'react';

type Api = CtrlApi<typeof importIntoCollectionController>;

// What the hooks read for a MongoDB collection, which has no SQL part: hooks run on every render.
const NO_TEXT = signal<string | null>(null);
const NO_FLAG = signal(false);
const NO_ROWS = signal<SqlImportFieldRow[]>([]);
const NO_OPTIONS = signal<SqlImportColumnOption[]>([]);
const NO_PREVIEW = signal<RedisImportPreview | null>(null);

export function useImportIntoCollectionBridge(api: Api): ImportIntoCollectionController {
  const filePath = useField(api.filePath);
  const canImport = useValue(api.canImport);
  const isImporting = useValue(api.isImporting);
  const importProgress = useValue(api.importProgress);
  const inputsLocked = useValue(api.inputsLocked);

  const format = useValue(api.form.format);
  const writeStrategy = useValue(api.form.writeStrategy);
  const stopOnError = useValue(api.form.stopOnError);
  const typeInference = useValue(api.form.typeInference);
  const csvDelimiter = useValue(api.form.csvDelimiter);
  const csvHasHeader = useValue(api.form.csvHasHeader);

  const connectionName = useValue(api.connectionName);

  // The SQL part.
  const sqlPart = api.sql;
  const previewLoading = useValue(sqlPart?.loading ?? NO_FLAG);
  const previewError = useValue(sqlPart?.previewError ?? NO_TEXT);
  const rows = useValue(sqlPart?.rows ?? NO_ROWS);
  const columnOptions = useValue(sqlPart?.columnOptions ?? NO_OPTIONS);
  const problem = useValue(sqlPart?.problem ?? NO_TEXT);
  const upsertReason = useValue(sqlPart?.upsertReason ?? NO_TEXT);
  const clearReason = useValue(sqlPart?.clearReason ?? NO_TEXT);
  const nullEmpty = useValue(sqlPart?.nullEmpty ?? NO_FLAG);

  // The Redis part.
  const redisPart = api.redis;
  const redisLoading = useValue(redisPart?.loading ?? NO_FLAG);
  const redisError = useValue(redisPart?.previewError ?? NO_TEXT);
  const redisPreview = useValue(redisPart?.preview ?? NO_PREVIEW);
  const redisProblem = useValue(redisPart?.problem ?? NO_TEXT);
  const redisPreparing = useValue(redisPart?.preparing ?? NO_FLAG);

  return useMemo(
    () => ({
      connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,

      format,
      onFormatChange: api.onFormatChange,
      filePath: filePath.value,
      setFilePath: api.setFilePath,
      browseFile: api.browseFile,

      writeStrategy,
      setWriteStrategy: api.setWriteStrategy,
      stopOnError,
      setStopOnError: api.setStopOnError,
      typeInference,
      setTypeInference: api.setTypeInference,

      csvDelimiter,
      setCsvDelimiter: api.setCsvDelimiter,
      csvHasHeader,
      setCsvHasHeader: api.setCsvHasHeader,

      isImporting,
      importProgress,
      cancel: api.cancel,
      inputsLocked,

      canImport,
      handleImport: api.handleImport,

      modalId: api.modalId,
      closeModal: api.closeModal,

      sql: sqlPart
        ? {
            engine: sqlPart.engine,
            previewLoading,
            previewError,
            rows,
            columnOptions,
            setColumn: sqlPart.setColumn,
            problem,
            upsertReason,
            clearReason,
            nullEmpty,
            setNullEmpty: sqlPart.setNullEmpty
          }
        : null,
      redis: redisPart
        ? {
            database: redisPart.database,
            previewLoading: redisLoading,
            previewError: redisError,
            preview: redisPreview,
            problem: redisProblem,
            preparing: redisPreparing
          }
        : null
    }),
    [
      api,
      connectionName,
      format,
      filePath.value,
      writeStrategy,
      stopOnError,
      typeInference,
      csvDelimiter,
      csvHasHeader,
      isImporting,
      importProgress,
      inputsLocked,
      canImport,
      sqlPart,
      previewLoading,
      previewError,
      rows,
      columnOptions,
      problem,
      upsertReason,
      clearReason,
      nullEmpty,
      redisPart,
      redisLoading,
      redisError,
      redisPreview,
      redisProblem,
      redisPreparing
    ]
  );
}
