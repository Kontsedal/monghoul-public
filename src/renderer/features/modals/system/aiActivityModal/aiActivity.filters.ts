/**
 * What AI Activity asks the audit trail for: the filters, the search and the page, and the four
 * filter sets that the list, the pager count and the two dropdowns read. Each filter change goes
 * back to the first page.
 */

import {
  type Ctx,
  computed,
  createField,
  debounced,
  type ReadSignal,
  signal
} from '@kontsedal/olas-core';
import type { MCPActivityFilter } from '@renderer/data/queries/mcp';
import type { MCPActivityOutcome } from '@shared/mcp/mcpActivity';
import type { MCPRiskClass } from '@shared/mcp/mcpApprovals';
import { PAGE_SIZE, SEARCH_DEBOUNCE_MS, startDateFor } from '../logsModal/logsModal.helpers';

/** What AI Activity keeps while another modal covers it. */
export interface AiActivityPlace {
  toolFilter: string;
  outcomeFilter: MCPActivityOutcome | 'all';
  riskFilter: MCPRiskClass | 'all';
  connectionFilter: string;
  clientFilter: string;
  timeRangeFilter: string;
  search: string;
  page: number;
  selectedActivityId: string | null;
  /** The list's scroll position. The bridge writes it; see `useListScrollMemo.ts`. */
  view: { scrollTop?: number };
}

export function createAiActivityFilters(
  ctx: Ctx,
  now: ReadSignal<number>,
  restored: AiActivityPlace | undefined
) {
  const toolFilter = signal<string>(restored?.toolFilter ?? 'all');
  const outcomeFilter = signal<MCPActivityOutcome | 'all'>(restored?.outcomeFilter ?? 'all');
  const riskFilter = signal<MCPRiskClass | 'all'>(restored?.riskFilter ?? 'all');
  const connectionFilter = signal<string>(restored?.connectionFilter ?? 'all');
  /** Who asked. `'all'` until there is more than one client in the trail to choose between. */
  const clientFilter = signal<string>(restored?.clientFilter ?? 'all');
  const timeRangeFilter = signal<string>(restored?.timeRangeFilter ?? 'all');
  // Annotated for the same reason the operations search is: `createField(ctx, '')` narrows to `Field<''>`.
  const searchInput = createField<string>(ctx, restored?.search ?? '');
  const page = signal(restored?.page ?? 0);

  const debouncedSearch = debounced(searchInput, SEARCH_DEBOUNCE_MS);
  ctx.onDispose(() => debouncedSearch.dispose());

  /** A new search resets the page, but not at construction: an uncovered window keeps its page. */
  let searchSettled = false;
  ctx.effect(() => {
    void debouncedSearch.value;
    if (!searchSettled) {
      searchSettled = true;
      return;
    }
    page.set(0);
  });

  const searchHighlight = computed(() => debouncedSearch.value.trim());
  const startDate = computed(() => startDateFor(timeRangeFilter.value, now.value));

  /** Shared by the list and the count, so a new filter cannot reach one and miss the other. */
  function baseFilters(): MCPActivityFilter {
    const f: MCPActivityFilter = {};
    if (toolFilter.value !== 'all') f.toolName = toolFilter.value;
    if (outcomeFilter.value !== 'all') f.outcome = outcomeFilter.value;
    if (riskFilter.value !== 'all') f.riskClass = riskFilter.value;
    if (connectionFilter.value !== 'all') f.connectionId = connectionFilter.value;
    if (clientFilter.value !== 'all') f.clientName = clientFilter.value;
    if (debouncedSearch.value.trim()) f.searchQuery = debouncedSearch.value.trim();
    if (startDate.value) f.startDate = startDate.value;
    return f;
  }

  const aiFilters = computed<MCPActivityFilter>(() => ({
    ...baseFilters(),
    limit: PAGE_SIZE,
    offset: page.value * PAGE_SIZE
  }));

  const aiCountFilters = computed<MCPActivityFilter | undefined>(() => {
    const f = baseFilters();
    return Object.keys(f).length > 0 ? f : undefined;
  });

  /** The Tool dropdown's scope: every filter EXCEPT the tool, for `collectionOptions`' reason. */
  const toolScopeFilters = computed<MCPActivityFilter | undefined>(() => {
    const f = baseFilters();
    delete f.toolName;
    return Object.keys(f).length > 0 ? f : undefined;
  });

  /** And the same for the client dropdown — picking one client must not empty its own options. */
  const clientScopeFilters = computed<MCPActivityFilter | undefined>(() => {
    const f = baseFilters();
    delete f.clientName;
    return Object.keys(f).length > 0 ? f : undefined;
  });

  const activeFilterCount = computed(
    () =>
      [
        toolFilter.value !== 'all',
        outcomeFilter.value !== 'all',
        riskFilter.value !== 'all',
        connectionFilter.value !== 'all',
        clientFilter.value !== 'all',
        timeRangeFilter.value !== 'all',
        searchInput.value.trim() !== ''
      ].filter(Boolean).length
  );

  const hasActiveFilters = computed(() => activeFilterCount.value > 0);

  function handleToolChange(value: string): void {
    toolFilter.set(value);
    page.set(0);
  }

  function handleOutcomeChange(value: string): void {
    outcomeFilter.set(value as MCPActivityOutcome | 'all');
    page.set(0);
  }

  function handleRiskChange(value: string): void {
    riskFilter.set(value as MCPRiskClass | 'all');
    page.set(0);
  }

  function handleConnectionChange(value: string): void {
    connectionFilter.set(value);
    page.set(0);
  }

  function handleClientChange(value: string): void {
    clientFilter.set(value);
    page.set(0);
  }

  function handleTimeRangeChange(value: string): void {
    timeRangeFilter.set(value);
    page.set(0);
  }

  function resetFilters(): void {
    toolFilter.set('all');
    outcomeFilter.set('all');
    riskFilter.set('all');
    connectionFilter.set('all');
    clientFilter.set('all');
    timeRangeFilter.set('all');
    searchInput.set('');
    page.set(0);
  }

  return {
    toolFilter,
    outcomeFilter,
    riskFilter,
    connectionFilter,
    clientFilter,
    timeRangeFilter,
    searchInput,
    searchHighlight,
    page,
    hasActiveFilters,
    activeFilterCount,
    aiFilters,
    aiCountFilters,
    toolScopeFilters,
    clientScopeFilters,
    handleToolChange,
    handleOutcomeChange,
    handleRiskChange,
    handleConnectionChange,
    handleClientChange,
    handleTimeRangeChange,
    resetFilters,
    /** The filters' part of the place this window keeps. */
    place: (): Omit<AiActivityPlace, 'selectedActivityId' | 'view'> => ({
      toolFilter: toolFilter.peek(),
      outcomeFilter: outcomeFilter.peek(),
      riskFilter: riskFilter.peek(),
      connectionFilter: connectionFilter.peek(),
      clientFilter: clientFilter.peek(),
      timeRangeFilter: timeRangeFilter.peek(),
      search: searchInput.peek(),
      page: page.peek()
    })
  };
}
