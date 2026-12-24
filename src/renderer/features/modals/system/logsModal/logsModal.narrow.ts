/**
 * The Logs modal's narrow layout: below 640 px the window shows the list, and a row opens its
 * detail in the list's place with Back. The bridge sets `narrow`; filters, selection, page, scroll
 * and open rows live in the controller and the view memo, so a layout switch keeps them. The
 * first-row auto-select still selects but does not open the detail. A sibling module
 * (`.wiki/guides/client-architecture.md`).
 */
import type { Signal } from '@kontsedal/olas-core';
import { signal } from '@kontsedal/olas-core';

export function createLogsNarrow(selectedLogId: Signal<string | null>, openAtStart = false) {
  const narrow = signal(false);
  /**
   * The narrow layout shows the detail in place of the list. Not kept in the place. A window
   * opened on one entry (`initialLogId`) starts with its detail open.
   */
  const detailOpen = signal(openAtStart);

  function setNarrow(value: boolean): void {
    if (value !== narrow.peek()) narrow.set(value);
  }

  /** A click or Enter on a row in the narrow layout: select it and show its detail. */
  function openDetail(logId: string): void {
    selectedLogId.set(logId);
    detailOpen.set(true);
  }

  function handleBack(): void {
    detailOpen.set(false);
  }

  /** Escape in the narrow detail goes Back first and keeps the selection. */
  function backOnEscape(): boolean {
    if (!narrow.peek() || !detailOpen.peek()) return false;
    detailOpen.set(false);
    return true;
  }

  return { narrow, detailOpen, setNarrow, openDetail, handleBack, backOnEscape };
}
