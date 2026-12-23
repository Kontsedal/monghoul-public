/**
 * The view contract, stated explicitly: an inferred controller type cannot survive an api that
 * holds signals.
 */
import type { LongTaskProgress } from '@renderer/workspace/longTask';

export interface ExportQueryProgressController {
  modalId: string;
  closeModal: (id: string) => void;
  format: 'json' | 'csv' | 'xlsx';
  /** The file type's name in the text: JSON, CSV, TSV or XLSX. */
  formatLabel: string;
  filePath: string;
  isRunning: boolean;
  progress: LongTaskProgress | null;
  cancel: () => void;
}
