/**
 * Unwraps `exportCollectionController`'s signals into the plain-value controller the view expects.
 *
 * The three display projections over `profilesQuery` — the breadcrumb label, the
 * target-connection options and the target-database options for the selected target — are
 * controller computeds, read through `use(...)` like every other value here.
 */
import type { CtrlApi } from '@kontsedal/olas-core';
import { useField, useValue } from '@kontsedal/olas-react';
import type { exportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.controller';
import type { ExportCollectionController } from '@renderer/features/modals/dataTransfer/exportCollectionModal/exportCollectionModal.types';
import { useMemo } from 'react';

type Api = CtrlApi<typeof exportCollectionController>;

export function useExportCollectionBridge(api: Api): ExportCollectionController {
  const connectionName = useValue(api.connectionName);
  const connectionOptions = useValue(api.connectionOptions);
  const targetDatabaseOptions = useValue(api.targetDatabaseOptions);

  const destination = useValue(api.destination);
  const writeMode = useValue(api.writeMode);
  const copyIndexes = useValue(api.copyIndexes);
  const ejsonMode = useValue(api.ejsonMode);
  const jsonFormat = useValue(api.jsonFormat);
  const prettyPrint = useValue(api.prettyPrint);
  const compress = useValue(api.compress);
  const csvDelimiter = useValue(api.csvDelimiter);
  const csvFlattenArrays = useValue(api.csvFlattenArrays);
  const csvBom = useValue(api.csvBom);
  const csvEscapeFormulas = useValue(api.csvEscapeFormulas);
  const limit = useValue(api.limit);
  const filter = useValue(api.filter);
  const canExport = useValue(api.canExport);
  const isExporting = useValue(api.isExporting);
  const exportProgress = useValue(api.exportProgress);
  const redisPattern = useValue(api.redisPattern);
  const redisType = useValue(api.redisType);
  const redisMaxKeys = useValue(api.redisMaxKeys);
  const redisPatternError = useValue(api.redisPatternError);
  const redisMaxKeysError = useValue(api.redisMaxKeysError);
  const redisTypeError = useValue(api.redisTypeError);
  const redisTypeOptions = useValue(api.redisTypeOptions);

  const filePath = useField(api.filePath);
  const targetConnectionId = useField(api.targetConnectionId);
  const targetDbName = useField(api.targetDbName);
  const targetCollectionName = useField(api.targetCollectionName);

  return useMemo(
    () => ({
      modalId: api.modalId,
      closeModal: api.closeModal,
      prefillTarget: api.prefillTarget,

      connectionName,
      dbName: api.dbName,
      collectionName: api.collectionName,
      sqlEngine: api.sqlEngine,
      redis:
        api.redisDatabase === null
          ? null
          : {
              database: api.redisDatabase,
              pattern: redisPattern,
              setPattern: (value) => api.redisPattern.set(value),
              patternError: redisPatternError,
              type: redisType,
              setType: (value) => api.redisType.set(value),
              typeOptions: redisTypeOptions,
              maxKeys: redisMaxKeys,
              setMaxKeys: (value) => api.redisMaxKeys.set(value),
              maxKeysError: redisMaxKeysError,
              typeError: redisTypeError
            },

      destination,
      handleDestinationChange: api.handleDestinationChange,

      filePath: filePath.value,
      setFilePath: (value) => api.filePath.set(value),
      handleBrowseFile: api.handleBrowseFile,

      connectionOptions,
      targetConnectionId: targetConnectionId.value,
      setTargetConnectionId: (value) => api.targetConnectionId.set(value),
      targetDatabaseOptions,
      targetDbName: targetDbName.value,
      setTargetDbName: (value) => api.targetDbName.set(value),
      targetCollectionName: targetCollectionName.value,
      setTargetCollectionName: (value) => api.targetCollectionName.set(value),
      writeMode,
      setWriteMode: (value) => api.writeMode.set(value),
      copyIndexes,
      handleToggleCopyIndexes: api.toggleCopyIndexes,

      ejsonMode,
      setEjsonMode: (value) => api.ejsonMode.set(value),
      jsonFormat,
      setJSONFormat: (value) => api.jsonFormat.set(value),
      prettyPrint,
      setPrettyPrint: (value) => api.prettyPrint.set(value),
      compress,
      setCompress: api.setCompress,
      csvDelimiter,
      setCsvDelimiter: (value) => api.csvDelimiter.set(value),
      csvFlattenArrays,
      setCsvFlattenArrays: (value) => api.csvFlattenArrays.set(value),
      csvBom,
      setCsvBom: (value) => api.csvBom.set(value),
      csvEscapeFormulas,
      setCsvEscapeFormulas: (value) => api.csvEscapeFormulas.set(value),
      limit,
      setLimit: (value) => api.limit.set(value),
      filter,
      setFilter: (value) => api.filter.set(value),

      isExporting,
      exportProgress,
      canExport,
      handleExport: api.handleExport,
      cancel: api.cancel
    }),
    [
      api,
      connectionName,
      connectionOptions,
      targetDatabaseOptions,
      destination,
      filePath.value,
      targetConnectionId.value,
      targetDbName.value,
      targetCollectionName.value,
      writeMode,
      copyIndexes,
      ejsonMode,
      jsonFormat,
      prettyPrint,
      compress,
      csvDelimiter,
      csvFlattenArrays,
      csvBom,
      csvEscapeFormulas,
      limit,
      filter,
      redisPattern,
      redisType,
      redisMaxKeys,
      redisPatternError,
      redisMaxKeysError,
      redisTypeError,
      redisTypeOptions,
      isExporting,
      exportProgress,
      canExport
    ]
  );
}
