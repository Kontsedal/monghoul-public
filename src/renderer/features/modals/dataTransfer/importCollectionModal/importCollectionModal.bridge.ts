/**
 * Unwraps `importCollectionController`'s signals into the plain-value controller the view expects.
 * Holds **no** cache read — the breadcrumb label is a controller computed over the controller's own
 * `profilesQuery` subscription.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { importCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.controller';
import type { ImportCollectionController } from '@renderer/features/modals/dataTransfer/importCollectionModal/importCollectionModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof importCollectionController>;

export function useImportCollectionBridge(api: Api): ImportCollectionController {
  const filePath = useField(api.filePath);
  const collectionName = useField(api.collectionName);
  const canImport = useValue(api.canImport);
  const isImporting = useValue(api.isImporting);
  const importProgress = useValue(api.importProgress);

  const format = useValue(api.form.format);
  const writeStrategy = useValue(api.form.writeStrategy);
  const stopOnError = useValue(api.form.stopOnError);
  const typeInference = useValue(api.form.typeInference);
  const csvDelimiter = useValue(api.form.csvDelimiter);
  const csvHasHeader = useValue(api.form.csvHasHeader);

  const connectionName = useValue(api.connectionName);

  return useMemo(
    () => ({
      connectionName,
      dbName: api.dbName,

      format,
      onFormatChange: api.onFormatChange,

      filePath: filePath.value,
      setFilePath: (value) => api.filePath.set(value),
      browseFile: api.browseFile,

      collectionName: collectionName.value,
      setCollectionName: (value) => api.collectionName.set(value),

      writeStrategy,
      setWriteStrategy: (value) => api.form.writeStrategy.set(value),
      stopOnError,
      setStopOnError: (value) => api.form.stopOnError.set(value),
      typeInference,
      setTypeInference: (value) => api.form.typeInference.set(value),

      csvDelimiter,
      setCsvDelimiter: (value) => api.form.csvDelimiter.set(value),
      csvHasHeader,
      setCsvHasHeader: (value) => api.form.csvHasHeader.set(value),

      isImporting,
      importProgress,
      cancel: api.cancel,

      handleImport: api.handleImport,
      canImport,

      modalId: api.modalId,
      closeModal: api.closeModal
    }),
    [
      api,
      connectionName,
      format,
      filePath.value,
      collectionName.value,
      writeStrategy,
      stopOnError,
      typeInference,
      csvDelimiter,
      csvHasHeader,
      isImporting,
      importProgress,
      canImport
    ]
  );
}
