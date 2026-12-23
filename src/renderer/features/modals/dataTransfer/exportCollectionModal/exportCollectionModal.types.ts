/**
 * The view contract, stated explicitly.
 */

import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { EjsonMode, JSONFormat } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { ExportDestination } from '@shared/types';
import type { RedisExportKind } from './exportCollectionModal.redis';

/** How documents land in the target collection when copying, not exporting. */
export type CopyWriteMode = 'insert' | 'upsert' | 'insertOnly';

export interface ExportCollectionModalProps {
  connectionId: string;
  dbName: string;
  collectionName: string;
  /** Present when opened as "Copy Collection" from a target's context menu. */
  prefillTarget?: {
    connectionId: string;
    dbName: string;
  };
  /**
   * A SQL table's export: the same window, with the table as its source.
   * `collectionName` is then the table's shown name.
   */
  sql?: { locator: BrowseLocator };
  /**
   * A Redis database's Export keys: the same window, with the database as its
   * source, one JSON lines file and no format choice. `collectionName` is then `db<N>`.
   */
  redis?: RedisExportKind;
}

export interface ExportCollectionController {
  modalId: string;
  closeModal: (id: string) => void;
  prefillTarget: ExportCollectionModalProps['prefillTarget'];

  connectionName: string;
  dbName: string;
  collectionName: string;
  /** The SQL engine of a table's export, or null for a MongoDB collection. */
  sqlEngine: 'postgresql' | 'clickhouse' | 'sqlite' | null;
  /** The fields of a Redis database's Export keys, or null for any other export. */
  redis: {
    database: number;
    pattern: string;
    setPattern: (value: string) => void;
    patternError: string | null;
    type: string;
    setType: (value: string) => void;
    typeOptions: { value: string; label: string }[];
    maxKeys: string;
    setMaxKeys: (value: string) => void;
    maxKeysError: string | null;
    /** A type the export cannot write, or null. */
    typeError: string | null;
  } | null;

  destination: ExportDestination;
  handleDestinationChange: (value: string) => void;

  filePath: string;
  setFilePath: (value: string) => void;
  handleBrowseFile: () => void;

  connectionOptions: { value: string; label: string }[];
  targetConnectionId: string;
  setTargetConnectionId: (value: string) => void;
  /** Databases of whichever connection is currently the target. */
  targetDatabaseOptions: { value: string; label: string }[];
  targetDbName: string;
  setTargetDbName: (value: string) => void;
  targetCollectionName: string;
  setTargetCollectionName: (value: string) => void;
  writeMode: CopyWriteMode;
  setWriteMode: (value: CopyWriteMode) => void;
  copyIndexes: boolean;
  handleToggleCopyIndexes: () => void;

  ejsonMode: EjsonMode;
  setEjsonMode: (value: EjsonMode) => void;
  jsonFormat: JSONFormat;
  setJSONFormat: (value: JSONFormat) => void;
  prettyPrint: boolean;
  setPrettyPrint: (value: boolean) => void;
  compress: boolean;
  /** Not the plain signal setter: toggling compression clears `filePath`. */
  setCompress: (value: boolean) => void;
  csvDelimiter: string;
  setCsvDelimiter: (value: string) => void;
  csvFlattenArrays: boolean;
  setCsvFlattenArrays: (value: boolean) => void;
  /** Lead the CSV with a UTF-8 BOM so Excel decodes it as UTF-8. Defaults to on. */
  csvBom: boolean;
  setCsvBom: (value: boolean) => void;
  csvEscapeFormulas: boolean;
  setCsvEscapeFormulas: (value: boolean) => void;
  limit: string;
  setLimit: (value: string) => void;
  filter: string;
  setFilter: (value: string) => void;

  isExporting: boolean;
  exportProgress: LongTaskProgress | null;
  canExport: boolean;
  handleExport: () => void;
  cancel: () => void;
}
