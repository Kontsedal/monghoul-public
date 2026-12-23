/**
 * Unwraps `exportDatabaseController`'s signals into the plain-value controller the view expects.
 *
 * Nothing is pushed in: the breadcrumb label, the target-connection options and the collection list
 * the controller needs for *logic* are all controller values, and `api.availableCollections` is a
 * `computed` this bridge only reads.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { exportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.controller';
import type { ExportDatabaseController } from '@renderer/features/modals/dataTransfer/exportDatabaseModal/exportDatabaseModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof exportDatabaseController>;

export function useExportDatabaseBridge(api: Api): ExportDatabaseController {
  const connectionName = useValue(api.connectionName);
  const connectionOptions = useValue(api.connectionOptions);

  const availableCollections = useValue(api.availableCollections);
  const selectedCollections = useValue(api.selectedCollections);
  const filteredCollections = useValue(api.filteredCollections);
  const allSelected = useValue(api.allSelected);
  const mode = useValue(api.mode);
  const format = useValue(api.format);
  const canExport = useValue(api.canExport);
  const isExporting = useValue(api.isExporting);
  const exportProgress = useValue(api.exportProgress);
  const sqlKinds = useValue(api.sqlKinds);
  const tablesCapped = useValue(api.tablesCapped);

  const dirPath = useField(api.dirPath);
  const targetConnectionId = useField(api.targetConnectionId);
  const targetDbName = useField(api.targetDbName);
  const collectionSearch = useField(api.collectionSearch);

  return useMemo(
    () => ({
      prefillTarget: api.prefillTarget,
      connectionId: api.connectionId,
      dbName: api.dbName,
      connectionName,
      sqlEngine: api.sqlEngine,
      sqlKinds,
      tablesCapped,

      mode,
      setMode: (value) => api.mode.set(value),

      dirPath: dirPath.value,
      setDirPath: (value) => api.dirPath.set(value),
      browseDirectory: api.browseDirectory,
      format,
      setFormat: api.chooseFormat,

      targetConnectionId: targetConnectionId.value,
      setTargetConnectionId: (value) => api.targetConnectionId.set(value),
      targetDbName: targetDbName.value,
      setTargetDbName: (value) => api.targetDbName.set(value),
      connectionOptions,

      allCollectionNames: availableCollections,
      filteredCollections,
      selectedCollections,
      collectionSearch: collectionSearch.value,
      setCollectionSearch: (value) => api.collectionSearch.set(value),
      toggleCollection: api.toggleCollection,
      selectAll: api.selectAll,
      deselectAll: api.deselectAll,
      allSelected,

      isExporting,
      exportProgress,
      canExport,
      handleExport: api.handleExport,
      cancel: api.cancel,

      modalId: api.modalId,
      closeModal: api.closeModal
    }),
    [
      api,
      connectionName,
      connectionOptions,
      mode,
      format,
      dirPath.value,
      targetConnectionId.value,
      targetDbName.value,
      collectionSearch.value,
      availableCollections,
      filteredCollections,
      selectedCollections,
      allSelected,
      isExporting,
      exportProgress,
      canExport,
      sqlKinds,
      tablesCapped
    ]
  );
}
