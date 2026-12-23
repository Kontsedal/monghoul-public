/**
 * The Logs modal's NESTING: a root row with children, such as a query with its
 * connection attempts, opens behind a chevron, and its first children show under it.
 *
 * - The list asks for the roots. Each row carries `children` (its visible children, and how many
 *   failed and still run), so the row says "3 attempts, 1 failed" before it opens.
 * - Opening a row reads its first 50 children with `parentOperationId`. A larger group ends in a
 *   "Show all N attempts" entry, which lists the group with its own paging, counts and export.
 *   The list never holds a whole storm of attempts inline.
 * - The reads are a collection of small controllers, one for each open row that is on the page,
 *   because the number of reads follows the user's clicks, and a controller may not create
 *   queries in a loop. Closing a row, or a page turn, disposes its read.
 * - `visibleRows` is the flat list the virtual list draws: each root, and under an open one its
 *   children, then the "Show all" entry or the state of the read.
 *
 * A flat list (the connection views, or one run's attempts) has no nesting: a connection row has
 * no children, and a child there is its own row.
 *
 * A sibling module (`.wiki/guides/client-architecture.md`).
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import {
  type ActivityFilter,
  type ActivityRow,
  activityChildrenQuery,
  CHILDREN_PAGE_SIZE
} from '@renderer/data/queries/operationLogs';

/** One read of one row's children. */
export const logChildrenController = defineController((ctx, props: { operationId: string }) => {
  const children = createQuery(ctx, activityChildrenQuery, {
    key: (): [string] => [props.operationId]
  });
  return {
    rows: computed(() => children.data.value?.rows),
    isLoading: children.isLoading,
    error: children.error,
    retry: (): void => {
      children.refetch().catch(() => {});
    }
  };
});

/** One line of the list the view draws. */
export type LogListEntry =
  | {
      kind: 'row';
      key: string;
      row: ActivityRow;
      /** 1 for a root (or any row of a flat list), 2 for a child under an open root. */
      level: 1 | 2;
      /** A root with children, in a nested list. */
      expandable: boolean;
      expanded: boolean;
      /** The root a child shows under. */
      parent?: ActivityRow;
    }
  | {
      /** The end of an open group larger than one read: "Show all N attempts". */
      kind: 'more';
      key: string;
      parent: ActivityRow;
      total: number;
    }
  | {
      /** An open group whose read is on its way, or failed. */
      kind: 'status';
      key: string;
      parent: ActivityRow;
      status: 'loading' | 'error';
      retry: () => void;
    };

export interface LogsNestingCollaborators {
  rows: ReadSignal<ActivityRow[] | undefined>;
  activityFilter: ReadSignal<ActivityFilter>;
  /** The open rows of a kept place. */
  restored: string[] | undefined;
}

export function createLogsNesting(ctx: Ctx, collaborators: LogsNestingCollaborators) {
  const { rows, activityFilter } = collaborators;
  /** The operation IDs of the open rows. Kept in the place, and across a page turn. */
  const expandedIds = signal<Set<string>>(new Set(collaborators.restored ?? []));

  /** A flat list has no nesting: the connection views, a Type of connection, one run. */
  const nested = computed(() => {
    const f = activityFilter.value;
    return f.mode !== 'all' && f.parentOperationId === undefined;
  });

  const isExpandable = (row: ActivityRow) => nested.value && (row.children?.total ?? 0) > 0;

  /** The open rows on the page: one read each. */
  const openOnPage = computed<readonly string[]>(() => {
    const open = expandedIds.value;
    if (open.size === 0) return [];
    return (rows.value ?? [])
      .filter((row) => open.has(row.operationId) && isExpandable(row))
      .map((row) => row.operationId);
  });

  const childReads = ctx.collection({
    source: openOnPage,
    keyOf: (id: string) => id,
    controller: logChildrenController,
    propsOf: (id: string) => ({ operationId: id })
  });

  const visibleRows = computed<LogListEntry[]>(() => {
    const list = rows.value;
    if (!list) return [];
    const open = expandedIds.value;
    const out: LogListEntry[] = [];
    for (const row of list) {
      const expandable = isExpandable(row);
      const expanded = expandable && open.has(row.operationId);
      out.push({ kind: 'row', key: row.logId, row, level: 1, expandable, expanded });
      if (!expanded) continue;
      const read = childReads.get(row.operationId);
      const children = read?.rows.value;
      if (children === undefined) {
        const failed = read?.error.value !== undefined;
        out.push({
          kind: 'status',
          key: `${row.logId}:status`,
          parent: row,
          status: failed ? 'error' : 'loading',
          retry: () => read?.retry()
        });
        continue;
      }
      for (const child of children) {
        out.push({
          kind: 'row',
          key: child.logId,
          row: child,
          level: 2,
          expandable: false,
          expanded: false,
          parent: row
        });
      }
      const total = row.children?.total ?? 0;
      if (total > CHILDREN_PAGE_SIZE && children.length < total) {
        out.push({ kind: 'more', key: `${row.logId}:more`, parent: row, total });
      }
    }
    return out;
  });

  /** The rows of the list, children too, in the order they are drawn. */
  const visibleLogRows = computed<ActivityRow[]>(() =>
    visibleRows.value.flatMap((entry) => (entry.kind === 'row' ? [entry.row] : []))
  );

  function toggleExpanded(operationId: string): void {
    const next = new Set(expandedIds.value);
    if (next.has(operationId)) next.delete(operationId);
    else next.add(operationId);
    expandedIds.set(next);
  }

  /**
   * Right opens a closed root. Left closes an open root, or selects the root of a child. Each
   * returns whether it did something, so the bridge knows whether to take the key.
   */
  function expandKey(
    selectedLogId: string | null,
    dir: 'open' | 'close',
    select: (logId: string) => void
  ): boolean {
    if (selectedLogId === null) return false;
    const entry = visibleRows.value.find(
      (item) => item.kind === 'row' && item.row.logId === selectedLogId
    );
    if (entry?.kind !== 'row') return false;
    if (entry.level === 2 && entry.parent) {
      if (dir !== 'close') return false;
      select(entry.parent.logId);
      return true;
    }
    if (!entry.expandable) return false;
    if (dir === 'open' && !entry.expanded) {
      toggleExpanded(entry.row.operationId);
      return true;
    }
    if (dir === 'close' && entry.expanded) {
      toggleExpanded(entry.row.operationId);
      return true;
    }
    return false;
  }

  return { nested, expandedIds, visibleRows, visibleLogRows, toggleExpanded, expandKey };
}
