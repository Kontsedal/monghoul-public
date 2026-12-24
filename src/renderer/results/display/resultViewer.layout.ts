/**
 * How the user laid the result out, saved on the tab: the pinned columns, the table's and the
 * tree's configuration, and the page size.
 */
import { type Ctx, createMutation, type Signal } from '@kontsedal/olas-core';
import type { TableConfig, TreeConfig } from '@shared/types';

export function createResultLayout(
  ctx: Ctx,
  {
    tabId,
    currentPage,
    pageSize
  }: { tabId: () => string; currentPage: Signal<number>; pageSize: Signal<number> }
) {
  const setPinnedColumnsMutation = createMutation(ctx, {
    id: 'tab.setPinnedColumns',
    mutate: (vars: { id: string; pinnedColumns: string[] }, { signal: sig }) =>
      ctx.deps.trpc.tab.setPinnedColumns.mutate(vars, { signal: sig })
  });
  const setTableConfigMutation = createMutation(ctx, {
    id: 'tab.setTableConfig',
    mutate: (vars: { id: string; tableConfig: TableConfig }, { signal: sig }) =>
      ctx.deps.trpc.tab.setTableConfig.mutate(vars, { signal: sig })
  });
  const setTreeConfigMutation = createMutation(ctx, {
    id: 'tab.setTreeConfig',
    mutate: (vars: { id: string; treeConfig: TreeConfig }, { signal: sig }) =>
      ctx.deps.trpc.tab.setTreeConfig.mutate(vars, { signal: sig })
  });
  const setPageSizeMutation = createMutation(ctx, {
    id: 'tab.setPageSize',
    mutate: (vars: { id: string; pageSize: number }, { signal: sig }) =>
      ctx.deps.trpc.tab.setPageSize.mutate(vars, { signal: sig })
  });

  function handlePinnedColumnsChange(columns: string[]): void {
    setPinnedColumnsMutation.run({ id: tabId(), pinnedColumns: columns }).catch(() => {});
  }
  /** Returned to the close-path drain (`pendingWrites.ts`), so quitting lands a pending write. */
  function handleTableConfigChange(config: TableConfig): Promise<unknown> {
    return setTableConfigMutation.run({ id: tabId(), tableConfig: config }).catch(() => {});
  }
  function handleTreeConfigChange(config: TreeConfig): Promise<unknown> {
    return setTreeConfigMutation.run({ id: tabId(), treeConfig: config }).catch(() => {});
  }
  function handlePageChange(page: number): void {
    currentPage.set(page);
  }
  function handlePageSizeChange(size: number): void {
    pageSize.set(size);
    currentPage.set(1);
    setPageSizeMutation.run({ id: tabId(), pageSize: size }).catch(() => {});
  }

  return {
    handlePinnedColumnsChange,
    handleTableConfigChange,
    handleTreeConfigChange,
    handlePageChange,
    handlePageSizeChange
  };
}
