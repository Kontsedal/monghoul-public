/**
 * The two modes that pick rows of the list: the ticks of a bulk delete, and the two sides of a
 * comparison. One is on at a time.
 */
import { signal } from '@kontsedal/olas-core';
import type { ActivityRow } from '@renderer/data/queries/operationLogs';
import { canCompare, hasActiveWork } from '../logsModal.helpers';

export function createLogsPickModes(visibleRows: () => readonly ActivityRow[]) {
  const selectedIds = signal<Set<string>>(new Set());
  const multiSelectMode = signal(false);

  const diffMode = signal(false);
  const diffLogIds = signal<[string | null, string | null]>([null, null]);

  /** A click and Space or Enter both come here, so the rule (`canCompare`) is checked here. */
  function handleDiffSelect(logId: string): void {
    const log = visibleRows().find((row) => row.logId === logId);
    if (!log || !canCompare(log)) return;
    const [a, b] = diffLogIds.value;
    if (a === null) {
      diffLogIds.set([logId, null]);
    } else if (b === null && a !== logId) {
      diffLogIds.set([a, logId]);
    } else {
      diffLogIds.set([logId, null]);
    }
  }

  function exitDiffMode(): void {
    diffMode.set(false);
    diffLogIds.set([null, null]);
  }

  /** Narrow layout: Back keeps side A and drops B. */
  function changeSecondSide(): void {
    const [a] = diffLogIds.value;
    diffLogIds.set([a, null]);
  }

  /** Active records have no tick: their work still runs. */
  function toggleSelect(logId: string): void {
    const row = visibleRows().find((log) => log.logId === logId);
    if (row && hasActiveWork(row)) return;
    const next = new Set(selectedIds.value);
    if (next.has(logId)) {
      next.delete(logId);
    } else {
      next.add(logId);
    }
    selectedIds.set(next);
  }

  function selectAll(): void {
    const list = visibleRows();
    selectedIds.set(new Set(list.filter((log) => !hasActiveWork(log)).map((log) => log.logId)));
  }

  function deselectAll(): void {
    selectedIds.set(new Set());
  }

  function exitMultiSelect(): void {
    multiSelectMode.set(false);
    selectedIds.set(new Set());
  }

  function handleToggleMultiSelect(): void {
    if (multiSelectMode.value) {
      exitMultiSelect();
    } else {
      multiSelectMode.set(true);
      diffMode.set(false);
      diffLogIds.set([null, null]);
    }
  }

  function handleToggleDiffMode(): void {
    if (diffMode.value) {
      exitDiffMode();
    } else {
      diffMode.set(true);
      diffLogIds.set([null, null]);
      multiSelectMode.set(false);
      selectedIds.set(new Set());
    }
  }

  return {
    multiSelectMode,
    selectedIds,
    handleToggleMultiSelect,
    toggleSelect,
    selectAll,
    deselectAll,
    exitMultiSelect,
    diffMode,
    diffLogIds,
    handleToggleDiffMode,
    handleDiffSelect,
    changeSecondSide,
    exitDiffMode
  };
}
