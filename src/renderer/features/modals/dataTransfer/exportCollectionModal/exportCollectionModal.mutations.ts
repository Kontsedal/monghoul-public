/** The writes of the export and copy-collection modal, one per file format, source and target. */
import { type Ctx, createMutation } from '@kontsedal/olas-core';
import type { EjsonMode, JSONFormat } from '@shared/dataTransfer';
import type { CopyWriteMode } from './exportCollectionModal.types';

/** Everything the three file exports send, whatever the format. */
export interface FileExportVars {
  connectionId: string;
  dbName: string;
  collectionName: string;
  grant: string;
  operationId: string;
  limit: number | undefined;
  filter: string | undefined;
}

export function createExportMutations(ctx: Ctx) {
  // Raw `createMutation`, not `trpcMutation`: they all share one catch that both toasts and
  // abandons progress tracking, and a wrapper's `onError` would toast a second time.
  const exportToCSV = createMutation(ctx, {
    id: 'export.exportToCSV',
    mutate: (
      vars: FileExportVars & {
        csvDelimiter: string;
        csvFlattenArrays: boolean;
        csvBom: boolean;
        csvEscapeFormulas: boolean;
        compress: boolean;
      },
      { signal }
    ) => ctx.deps.trpc.export.exportToCSV.mutate(vars, { signal })
  });

  const exportToJSON = createMutation(ctx, {
    id: 'export.exportToJSON',
    mutate: (
      vars: FileExportVars & {
        ejsonMode: EjsonMode;
        jsonFormat: JSONFormat;
        prettyPrint: boolean;
        compress: boolean;
      },
      { signal }
    ) => ctx.deps.trpc.export.exportToJSON.mutate(vars, { signal })
  });

  const exportToExcel = createMutation(ctx, {
    id: 'export.exportToExcel',
    mutate: (vars: FileExportVars, { signal }) =>
      ctx.deps.trpc.export.exportToExcel.mutate(vars, { signal })
  });

  /** A SQL table's export: the sidecar builds the statement from the locator. */
  const exportSqlTable = createMutation(ctx, {
    id: 'sqlExport.exportTable',
    mutate: (vars: Parameters<typeof ctx.deps.trpc.sqlExport.exportTable.mutate>[0], { signal }) =>
      ctx.deps.trpc.sqlExport.exportTable.mutate(vars, { signal })
  });

  /** A Redis database's keys to a JSON lines file. */
  const exportRedisKeys = createMutation(ctx, {
    id: 'redisExport.exportKeys',
    mutate: (vars: Parameters<typeof ctx.deps.trpc.redisExport.exportKeys.mutate>[0], { signal }) =>
      ctx.deps.trpc.redisExport.exportKeys.mutate(vars, { signal })
  });

  const exportToCollection = createMutation(ctx, {
    id: 'export.exportToCollection',
    mutate: (
      vars: {
        sourceConnectionId: string;
        sourceDbName: string;
        sourceCollectionName: string;
        targetConnectionId: string;
        targetDbName: string;
        targetCollectionName: string;
        operationId: string;
        limit: number | undefined;
        filter: string | undefined;
        writeMode: CopyWriteMode | undefined;
        copyIndexes: boolean | undefined;
        bypassWriteProtection?: true;
      },
      { signal }
    ) => ctx.deps.trpc.export.exportToCollection.mutate(vars, { signal })
  });

  return {
    exportToCSV,
    exportToJSON,
    exportToExcel,
    exportSqlTable,
    exportRedisKeys,
    exportToCollection
  };
}
