/**
 * Unwraps `importDatabaseController`'s signals into the plain-value controller the view expects.
 *
 * The one thing left here is what genuinely composes a controller value with a live field:
 * `breadcrumbFor(label, dbName)`.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useQuery, useValue } from '@kontsedal/olas-react';
import type { importDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.controller';
import { breadcrumbFor } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.helpers';
import type { ImportDatabaseController } from '@renderer/features/modals/dataTransfer/importDatabaseModal/importDatabaseModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof importDatabaseController>;

export function useImportDatabaseBridge(api: Api): ImportDatabaseController {
  const dbName = useField(api.dbName);
  const dirPath = useField(api.dirPath);
  const dirScan = useQuery(api.dirScan);
  const canImport = useValue(api.canImport);
  const isImporting = useValue(api.isImporting);
  const importProgress = useValue(api.importProgress);

  const format = useValue(api.form.format);
  const writeStrategy = useValue(api.form.writeStrategy);
  const stopOnError = useValue(api.form.stopOnError);
  const typeInference = useValue(api.form.typeInference);
  const csvDelimiter = useValue(api.form.csvDelimiter);
  const csvHasHeader = useValue(api.form.csvHasHeader);

  const label = useValue(api.connectionName);
  const availableDatabases = useValue(api.availableDatabases);
  const breadcrumbSegments = useMemo(
    () => breadcrumbFor(label, dbName.value),
    [label, dbName.value]
  );

  return useMemo(
    () => ({
      breadcrumbSegments,

      dbName: dbName.value,
      setDbName: (value) => api.dbName.set(value),
      showDbSelector: api.showDbSelector,
      availableDatabases,

      dirPath: dirPath.value,
      setDirPath: (value) => api.dirPath.set(value),
      browseDirectory: api.browseDirectory,
      dirScan: dirScan.data,

      format,
      setFormat: (value) => api.form.format.set(value),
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
      breadcrumbSegments,
      availableDatabases,
      dbName.value,
      dirPath.value,
      dirScan.data,
      format,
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
