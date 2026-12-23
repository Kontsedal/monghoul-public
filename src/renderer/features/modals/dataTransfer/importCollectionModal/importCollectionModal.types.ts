/** The view contract, stated explicitly. */

import type { LongTaskProgress } from '@renderer/workspace/longTask';
import type { ImportFormat, WriteStrategy } from '@shared/dataTransfer';

export interface ImportCollectionModalProps {
  connectionId: string;
  dbName: string;
}

export interface ImportCollectionController {
  connectionName: string;
  dbName: string;

  format: ImportFormat;
  onFormatChange: (value: string) => void;

  filePath: string;
  setFilePath: (value: string) => void;
  browseFile: () => void;

  collectionName: string;
  setCollectionName: (value: string) => void;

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
