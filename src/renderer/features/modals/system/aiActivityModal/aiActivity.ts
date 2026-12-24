/**
 * The AI Activity surface: the MCP audit trail, paged and filtered. The list, the pager count and
 * the tool dropdown use three filter sets. Auto-select-first is latched, since the list polls
 * every 5s. No MCP tool can clear this trail.
 */

import {
  type Ctx,
  computed,
  createMutation,
  createQuery,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import {
  type MCPActivityFilter,
  type MCPActivityListRow,
  mcpActivityClientsQuery,
  mcpActivityCountQuery,
  mcpActivityDetailQuery,
  mcpActivityListQuery,
  mcpActivityStorageSizeQuery,
  mcpActivityToolsQuery
} from '@renderer/data/queries/mcp';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { getShellQuery } from '@renderer/data/queries/workspace';
import { activateTab, addQueryTab } from '@renderer/data/writes/tabs';
import { openRedisConsole } from '@renderer/workspace/providers/redis/openRedisConsole';
import { ARGS_CODE_MAX_BYTES } from '@shared/mcp/mcpApprovals';
import {
  hasHiddenRedisParts,
  REDACTED_COMMAND_TEXT
} from '@shared/providers/redis/redisRedactionMarks';
import { isRedisDatabaseIndex } from '@shared/providers/redis/redisTab';
import { clearListSelection, stepSelection } from '../logsModal/list/logsModal.selection';
import { PAGE_SIZE, toolOptions } from '../logsModal/logsModal.helpers';
import { type AiActivityPlace, createAiActivityFilters } from './aiActivity.filters';

/** Panel tabs are activated; a detached tab's window is raised by its label. */
type TabLocation = { kind: 'panel' } | { kind: 'detached'; windowId: string };

/**
 * The submitted query: `argsFull` when recorded, else the capped `argsSummary.code`. A `truncated`
 * prefix may be copied but never run: part of a `deleteMany` filter is another delete.
 */
export interface RecordedCode {
  code: string;
  truncated: boolean;
}

function readCodeArg(args: unknown): string | null {
  if (!args || typeof args !== 'object') return null;
  const code = (args as Record<string, unknown>)['code'];
  return typeof code === 'string' && code.trim() !== '' ? code : null;
}

/** The `metadata` args mode's shape text, which must not become a tab's code. */
const CODE_SHAPE = /^string\(\d+\)$/;

function readSummaryCode(argsSummary: unknown): string | null {
  const code = readCodeArg(argsSummary);
  return code !== null && CODE_SHAPE.test(code) ? null : code;
}

export interface AiActivityCollaborators {
  /** The modal's shared 30s clock, so both halves floor relative times on the same tick. */
  now: ReadSignal<number>;
  /** Every paged read is gated on it. */
  isActiveView: ReadSignal<boolean>;
  /** False only when no assistant has recorded a call. */
  isAvailable: ReadSignal<boolean>;
  /** Cross-link out: show the operation log with `logId` selected. */
  showOperationLog: (logId: string) => void;
  /** The row to select on open, when the drawer linked here. */
  initialActivityId?: string;
  /** The place saved when another modal covered this one. */
  restored?: AiActivityPlace;
}

export function createAiActivity(ctx: Ctx, collaborators: AiActivityCollaborators) {
  const { now, isActiveView, isAvailable, showOperationLog, initialActivityId, restored } =
    collaborators;

  const filters = createAiActivityFilters(ctx, now, restored);
  const { page, toolFilter, clientFilter, aiFilters } = filters;
  /** The scroll position the bridge restores and records. Kept by reference, like Logs' memo. */
  const viewMemo: { scrollTop?: number } = restored?.view ?? {};

  /** Armed before the list resolves, since a linked row is rarely on the loaded page. */
  const selectedActivityId = signal<string | null>(initialActivityId ?? null);

  const activity = createQuery(ctx, mcpActivityListQuery, {
    key: (): [MCPActivityFilter] => [aiFilters.value],
    enabled: () => isActiveView.value
  });
  const activityCount = createQuery(ctx, mcpActivityCountQuery, {
    key: (): [MCPActivityFilter | undefined] => [filters.aiCountFilters.value],
    enabled: () => isActiveView.value
  });
  const activityTools = createQuery(ctx, mcpActivityToolsQuery, {
    key: (): [MCPActivityFilter | undefined] => [filters.toolScopeFilters.value],
    enabled: () => isActiveView.value
  });
  const activityClients = createQuery(ctx, mcpActivityClientsQuery, {
    key: (): [MCPActivityFilter | undefined] => [filters.clientScopeFilters.value],
    enabled: () => isActiveView.value
  });
  const activityStorageSize = createQuery(ctx, mcpActivityStorageSizeQuery, {
    key: () => [] as [],
    enabled: () => isAvailable.value
  });

  /** The selected row's full arguments and untruncated error. */
  const activityDetail = createQuery(ctx, mcpActivityDetailQuery, {
    key: (): [string] => [selectedActivityId.value ?? ''],
    enabled: () => !!selectedActivityId.value && isActiveView.value
  });

  /** `windows` adds detached tabs, which `tabMeta` misses, with the label to raise them. */
  const shellSub = createQuery(ctx, getShellQuery, { key: () => [] as [] });
  const tabLocations = computed<ReadonlyMap<string, TabLocation>>(() => {
    const shell = shellSub.data.value;
    const locations = new Map<string, TabLocation>();
    for (const tabId of Object.keys(shell?.tabMeta ?? {})) locations.set(tabId, { kind: 'panel' });
    for (const win of shell?.windows ?? []) {
      if (win.type === 'detached') locations.set(win.tabId, { kind: 'detached', windowId: win.id });
    }
    return locations;
  });

  const clearActivity = createMutation(ctx, {
    id: 'mcp.clearActivity',
    mutate: (_vars: undefined, { signal }) =>
      ctx.deps.trpc.mcp.clearActivity.mutate(undefined, { signal })
  });

  /** From the page when present, since the poll keeps it fresher; else from the by-id record. */
  const selectedActivity = computed<MCPActivityListRow | null>(() => {
    const id = selectedActivityId.value;
    if (!id) return null;
    const row = activity.data.value?.find((entry) => entry.id === id);
    if (row) return row;
    const detail = activityDetail.data.value;
    // Ids compared, not assumed: a keyed query serves the PREVIOUS key's data for the turn before
    // its own fetch lands, and rendering another call's record as this one is worse than
    // rendering the loading state for a frame.
    return detail && detail.id === id ? detail : null;
  });

  const totalPages = computed(() => {
    const count = activityCount.data.value;
    return count ? Math.ceil(count / PAGE_SIZE) : 0;
  });

  const toolFilterOptions = computed(() => {
    const names = [...(activityTools.data.value ?? [])];
    const selected = toolFilter.value;
    // Keep the current pick listed even when the scope stopped producing it, or narrowing the
    // dates would leave the dropdown showing a value it does not offer.
    if (selected !== 'all' && !names.includes(selected)) names.push(selected);
    return toolOptions(names.sort());
  });

  /**
   * The client filter's options; empty, and hidden, until a second assistant appears in the trail.
   */
  const clientFilterOptions = computed(() => {
    const names = [...(activityClients.data.value ?? [])];
    const selected = clientFilter.value;
    if (selected !== 'all' && !names.includes(selected)) names.push(selected);
    if (names.length < 2) return [];
    return [
      { value: 'all', label: 'All Assistants' },
      ...names.sort().map((name) => ({ value: name, label: name }))
    ];
  });

  /** Read off the list row: a keyed detail may still show the previous selection. */
  const canGoToTab = computed(() => {
    const tabId = selectedActivity.value?.tabId;
    return !!tabId && tabLocations.value.has(tabId);
  });

  /** The tab is gone: Reopen rather than Open in new tab. */
  const tabWasClosed = computed(() => {
    const tabId = selectedActivity.value?.tabId;
    return !!tabId && !tabLocations.value.has(tabId);
  });

  /** The untruncated copy first. The detail's id is checked, since a keyed query may lag a turn. */
  const recordedCode = computed<RecordedCode | null>(() => {
    const row = selectedActivity.value;
    if (!row) return null;
    const detail = activityDetail.data.value;
    const full = detail && detail.id === row.id ? readCodeArg(detail.argsFull) : null;
    if (full) return { code: full, truncated: false };
    const summary = readSummaryCode(row.argsSummary);
    if (!summary) return null;
    return { code: summary, truncated: summary.length > ARGS_CODE_MAX_BYTES };
  });

  /** Needs a connection and the whole query: Run over a prefix runs a different query. */
  const canOpenInNewTab = computed(
    () =>
      !!recordedCode.value &&
      !recordedCode.value.truncated &&
      !!selectedActivity.value?.connectionId
  );

  /** Keyed by the filters, so a poll cannot move a selection the user is reading. */
  let autoSelectedFor: string | null = null;
  ctx.effect(() => {
    if (!isActiveView.value) return;
    const list = activity.data.value;
    const listKey = JSON.stringify(aiFilters.value);
    if (!list || list.length === 0) {
      autoSelectedFor = null;
      return;
    }
    if (autoSelectedFor === listKey) return;
    autoSelectedFor = listKey;
    // Untracked: a tracked read is what would make a clear re-fire this effect.
    if (selectedActivityId.peek()) return;
    selectedActivityId.set(list[0]!.id);
  });

  // ── Keyboard arithmetic (the listener is the bridge's) ───────────────
  /** Shared with Operation Logs (`logsModal.selection.ts`). */
  function navigateSelection(delta: 1 | -1): boolean {
    return stepSelection(activity.data.value ?? [], (entry) => entry.id, selectedActivityId, delta);
  }

  function clearSelection(): boolean {
    return clearListSelection(activity.data.value ?? [], selectedActivityId);
  }

  function handleSelectActivity(id: string): void {
    selectedActivityId.set(id);
  }

  /** A page turn clears the selection, and the latch selects the new page's first row. */
  function turnPage(next: number): void {
    if (next === page.value) return;
    selectedActivityId.set(null);
    page.set(next);
  }

  function handlePrevPage(): void {
    turnPage(Math.max(0, page.value - 1));
  }

  function handleNextPage(): void {
    turnPage(Math.max(0, Math.min(totalPages.value - 1, page.value + 1)));
  }

  /** Clears only this trail; nothing else clears it, so an assistant cannot erase its own audit. */
  async function handleClearActivity(): Promise<void> {
    const confirmed = await ctx.deps.confirm.ask({
      title: 'Clear AI Activity',
      message: 'Are you sure you want to clear the whole AI activity trail?'
    });
    if (!confirmed) return;
    try {
      await clearActivity.run();
      await activity.refetch().catch(() => {});
      bindFor(ctx.deps.trpc, mcpActivityCountQuery).invalidateAll();
      bindFor(ctx.deps.trpc, mcpActivityToolsQuery).invalidateAll();
      bindFor(ctx.deps.trpc, mcpActivityClientsQuery).invalidateAll();
      bindFor(ctx.deps.trpc, mcpActivityStorageSizeQuery).invalidate();
      selectedActivityId.set(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unknown error';
      ctx.deps.toast.error('Failed to clear AI activity', { detail: message });
    }
  }

  /** The log link is soft, so check the row still exists before switching views. */
  async function handleOpenOperationLog(logId: string): Promise<void> {
    try {
      await ctx.deps.trpc.operationLogs.getActivity.query({ logId });
    } catch {
      ctx.deps.toast.error('That operation log was deleted');
      return;
    }
    showOperationLog(logId);
  }

  /** Put the recorded query in a fresh tab. It never autoruns: an assistant wrote it. */
  async function handleOpenInNewTab(): Promise<void> {
    const row = selectedActivity.value;
    const recorded = recordedCode.value;
    if (!row?.connectionId || !recorded || recorded.truncated) return;
    const dbName = row.dbName ?? '';
    // A SQL row opens a SQL draft of its engine, which runs nothing, as the Logs modal's Open as
    // draft does. The row names no engine, so the profile list does.
    const profiles = await ctx.deps.trpc.providerProfiles.list.query().catch(() => []);
    const providerId = profiles.find((p) => p.id === row.connectionId)?.providerId;
    // A Redis command opens a console of its index, which runs nothing, never a MongoDB tab.
    if (providerId === 'redis') {
      if (!isRedisDatabaseIndex(dbName)) {
        ctx.deps.toast.error('This command names no database to open it on.');
        return;
      }
      const tabId = await openRedisConsole(ctx.deps, {
        connectionId: row.connectionId,
        database: Number(dbName),
        text: recorded.code,
        title: `MCP Command (db${dbName})`
      });
      if (tabId !== null && hasHiddenRedisParts(recorded.code)) {
        ctx.deps.toast.warning(REDACTED_COMMAND_TEXT);
      }
      return;
    }
    if (providerId === 'postgresql' || providerId === 'clickhouse' || providerId === 'sqlite') {
      const schema = providerId === 'postgresql' ? row.argsSummary?.['schema'] : null;
      await ctx.deps.trpc.providerTabs.create
        .mutate({
          connectionId: row.connectionId,
          title: dbName || (row.connectionName ?? 'Query'),
          // A new draft formats its text first.
          format: true,
          request: {
            version: 1,
            providerId,
            kind: 'sql',
            // A SQLite file has one database, main.
            database: providerId === 'sqlite' ? 'main' : dbName,
            schema: typeof schema === 'string' ? schema : null,
            text: recorded.code,
            parameters: []
          }
        })
        .catch((error: unknown) => {
          ctx.deps.toast.error('Failed to open the query as a draft', {
            detail: error instanceof Error ? error.message : String(error)
          });
        });
      return;
    }
    const collection = row.argsSummary?.['collectionName'];
    const subject = typeof collection === 'string' && collection !== '' ? collection : undefined;
    // `addQueryTab` toasts and rethrows for the callers that sequence a write on success. There
    // is nothing to sequence here, so the message it already showed is the whole answer.
    await addQueryTab(ctx.deps.trpc, {
      connectionId: row.connectionId,
      dbName,
      code: recorded.code,
      title: subject && dbName ? `${dbName}:${subject}` : dbName || (row.connectionName ?? 'Query')
    }).catch(() => {});
  }

  async function handleGoToTab(tabId: string): Promise<void> {
    const location = tabLocations.peek().get(tabId);
    if (location?.kind === 'detached') {
      await ctx.deps.platform.focusWindow(location.windowId);
      return;
    }
    await activateTab(ctx.deps.trpc, { id: tabId }).catch(() => {});
  }

  return {
    // Filters
    toolFilter,
    outcomeFilter: filters.outcomeFilter,
    riskFilter: filters.riskFilter,
    connectionFilter: filters.connectionFilter,
    clientFilter,
    timeRangeFilter: filters.timeRangeFilter,
    searchInput: filters.searchInput,
    searchHighlight: filters.searchHighlight,
    hasActiveFilters: filters.hasActiveFilters,
    activeFilterCount: filters.activeFilterCount,
    handleToolChange: filters.handleToolChange,
    handleOutcomeChange: filters.handleOutcomeChange,
    handleRiskChange: filters.handleRiskChange,
    handleConnectionChange: filters.handleConnectionChange,
    handleClientChange: filters.handleClientChange,
    handleTimeRangeChange: filters.handleTimeRangeChange,
    resetFilters: filters.resetFilters,
    toolFilterOptions,
    clientFilterOptions,

    // List + pager
    activity,
    activityCount,
    totalPages,
    page,
    handlePrevPage,
    handleNextPage,

    // Selection
    selectedActivity,
    selectedActivityId,
    activityDetail,
    handleSelectActivity,
    navigateSelection,
    clearSelection,

    // Actions
    handleClearActivity,
    isClearActivityPending: clearActivity.isPending,
    handleOpenOperationLog,
    handleGoToTab,
    canGoToTab,
    tabWasClosed,
    recordedCode,
    canOpenInNewTab,
    handleOpenInNewTab,

    // Settings line
    activityStorageSize,

    // The place this window keeps while another modal covers it
    viewMemo,
    place: (): AiActivityPlace => ({
      ...filters.place(),
      selectedActivityId: selectedActivityId.peek(),
      view: viewMemo
    })
  };
}
