import type { OperationKind, OperationStatus } from '@shared/operations';
import type { RefObject } from 'react';

type OperationItem = {
  id: string;
  kind: OperationKind;
  title: string;
  /** `null` is indeterminate — the row shows a spinner instead of a percentage and a bar. */
  progress: number | null;
  progressDescription: string;
  status: OperationStatus;
  connectionName?: string;
  cancellable: boolean;
  /** The open tab the row opens on a click. */
  tabId?: string;
};

export type CurrentOperationsController = {
  operations: OperationItem[];
  runningCount: number;
  /** `null` when nothing measurable is running — the trigger bar goes indeterminate. */
  overallProgress: number | null;
  isExpanded: boolean;
  onToggleExpanded: () => void;
  /** Close only — the popover's own dismiss button, which must not re-open on a double click. */
  onClose: () => void;
  onCancel: (operationId: string) => void;
  /** Open the row's tab and close the popover. */
  onOpenTab: (tabId: string) => void;
  popoverRef: RefObject<HTMLDivElement | null>;
  buttonRef: RefObject<HTMLButtonElement | null>;
};
