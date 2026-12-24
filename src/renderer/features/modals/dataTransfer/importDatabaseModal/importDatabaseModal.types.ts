/**
 * The view contract, stated explicitly: an inferred controller type cannot survive an api that
 * holds signals.
 */

import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';

export interface ImportDatabaseModalProps {
  connectionId: string;
  /** Can be an empty string when opened from the connection menu. */
  dbName: string;
}

export interface DirectoryScan {
  count: number;
}

export interface ImportDatabaseController {
  breadcrumbSegments: { label: string; highlight?: boolean }[];

  dbName: string;
  setDbName: (value: string) => void;
  showDbSelector: boolean;
  availableDatabases: string[];

  dirPath: string;
  setDirPath: (value: string) => void;
  browseDirectory: () => void;
  dirScan: DirectoryScan | undefined;

  format: ImportFormat;
  setFormat: (value: ImportFormat) => void;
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

  handleImport: () => void;
  canImport: boolean;

  modalId: string;
  closeModal: (id: string) => void;
}
