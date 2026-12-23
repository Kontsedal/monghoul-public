/**
 * The view contract, stated explicitly.
 */
import type { LongTaskProgress } from '@renderer/workspace/longTask';

/** Write files to disk, or copy the database into another connection. */
export type ExportMode = 'files' | 'database';
/** Excel for a SQL database only; MongoDB's database export has none. */
export type ExportFormat = 'json' | 'csv' | 'xlsx';

export interface ExportDatabaseModalProps {
  connectionId: string;
  dbName: string;
  /** Present when opened as "Copy Database" from a target's context menu. */
  prefillTarget?: {
    connectionId: string;
    dbName?: string;
  };
  /** A SQL database's export to files: its tables, no copy mode. */
  sql?: { providerId: 'postgresql' | 'clickhouse' | 'sqlite' };
}

export interface ExportDatabaseController {
  prefillTarget: ExportDatabaseModalProps['prefillTarget'];
  connectionId: string;
  dbName: string;
  connectionName: string;
  /** The SQL engine of the database, or null for MongoDB. */
  sqlEngine: 'postgresql' | 'clickhouse' | 'sqlite' | null;
  /**
   * The rows of a SQL list that are no table, with their kind's words (`view`, `materialized
   * view`, `foreign table`): they start unselected.
   */
  sqlKinds: ReadonlyMap<string, string>;
  /** The SQL list stops at its cap, so some tables are not in it. */
  tablesCapped: boolean;

  mode: ExportMode;
  setMode: (value: ExportMode) => void;

  dirPath: string;
  setDirPath: (value: string) => void;
  browseDirectory: () => void;
  format: ExportFormat;
  setFormat: (value: ExportFormat) => void;

  targetConnectionId: string;
  setTargetConnectionId: (value: string) => void;
  targetDbName: string;
  setTargetDbName: (value: string) => void;
  connectionOptions: { value: string; label: string }[];

  allCollectionNames: string[];
  /** Narrowed by `collectionSearch`; what the checkbox list renders. */
  filteredCollections: string[];
  selectedCollections: Set<string>;
  collectionSearch: string;
  setCollectionSearch: (value: string) => void;
  toggleCollection: (name: string) => void;
  selectAll: () => void;
  deselectAll: () => void;
  allSelected: boolean;

  isExporting: boolean;
  exportProgress: LongTaskProgress | null;
  canExport: boolean;
  handleExport: () => void;
  cancel: () => void;

  modalId: string;
  closeModal: (id: string) => void;
}
