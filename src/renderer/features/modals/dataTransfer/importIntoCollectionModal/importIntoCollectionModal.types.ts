/**
 * The view contract, stated explicitly: an inferred controller type cannot survive an api that
 * holds signals.
 */

import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import type { RedisImportPreview } from '@shared/providers/redis/redisKeysImport';

export interface ImportIntoCollectionModalProps {
  connectionId: string;
  dbName: string;
  collectionName: string;
  /** A SQL table's import: the table, and `collectionName` is its shown name. */
  sql?: { locator: BrowseLocator };
  /** A Redis database's Import keys: `collectionName` is `db<N>`. */
  redis?: { database: number };
}

/** The Redis part of the window; null for another engine. */
export interface RedisImportView {
  database: number;
  previewLoading: boolean;
  previewError: string | null;
  preview: RedisImportPreview | null;
  /** Why Start is off for a file that was read, or null. */
  problem: string | null;
  /** The review runs: replace counts the file's keys that exist. */
  preparing: boolean;
}

/** One file field of a SQL import's column map: the column it goes to, '' to skip it. */
export interface SqlImportFieldRow {
  field: string;
  column: string;
  /** The field's value in the first row, for the eye; absent when the file has no row. */
  sample?: string | null;
}

/** A column the map offers; a column the import cannot write is shown and not choosable. */
export interface SqlImportColumnOption {
  value: string;
  label: string;
  disabled?: boolean;
  description?: string;
}

/** The SQL part of the window; null for a MongoDB collection. */
export interface SqlImportView {
  engine: 'postgresql' | 'clickhouse' | 'sqlite';
  previewLoading: boolean;
  previewError: string | null;
  rows: SqlImportFieldRow[];
  columnOptions: SqlImportColumnOption[];
  setColumn: (field: string, column: string) => void;
  /** Why the map cannot import, or null. */
  problem: string | null;
  /** Why Upsert is off (no primary key; ClickHouse has none), or null. */
  upsertReason: string | null;
  /** Why Clear table, then insert is off (a SQLite table other tables name), or null. */
  clearReason: string | null;
  nullEmpty: boolean;
  setNullEmpty: (value: boolean) => void;
}

export interface ImportIntoCollectionController {
  connectionName: string;
  dbName: string;
  collectionName: string;

  format: ImportFormat;
  onFormatChange: (value: string) => void;
  filePath: string;
  setFilePath: (value: string) => void;
  browseFile: () => void;

  writeStrategy: WriteStrategy;
  setWriteStrategy: (value: WriteStrategy) => void;
  stopOnError: boolean;
  setStopOnError: (value: boolean) => void;
  typeInference: boolean;
  setTypeInference: (value: boolean) => void;

  csvDelimiter: string;
  setCsvDelimiter: (value: string) => void;
  csvHasHeader: boolean;
  setCsvHasHeader: (value: boolean) => void;

  isImporting: boolean;
  importProgress: LongTaskProgress | null;
  cancel: () => void;
  /** The review or the import runs: the file, its options and the map do not change. */
  inputsLocked: boolean;

  canImport: boolean;
  handleImport: () => void;

  modalId: string;
  closeModal: (id: string) => void;

  sql: SqlImportView | null;
  redis: RedisImportView | null;
}
