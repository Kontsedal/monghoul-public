/**
 * The `mcp` reads: settings (10s poll), the tool switchboard, the approval queue and the AI
 * activity
 * trail (`src/sidecar/mcp/activity/mcpActivityModel.ts`). Pushes keep most of them current; polls catch drops.
 */
import { defineQuery } from '@kontsedal/olas-core';
import type { TrpcClient } from '@renderer/platform/deps';

/** The input member of an optional-input procedure; `NonNullable` would leave `void`. */
type QueryInput<F extends (...args: never[]) => unknown> = Extract<Parameters<F>[0], object>;

/** The MCP server settings, as the procedure returns them (takes no input). */
export type MCPSettings = Awaited<ReturnType<TrpcClient['mcp']['getSettings']['query']>>;

/** Derived from the procedure, so a field the server drops breaks here. */
export type MCPPendingApprovals = Awaited<
  ReturnType<TrpcClient['mcp']['listPendingApprovals']['query']>
>;
export type MCPPendingApproval = MCPPendingApprovals[number];

/** The filter both list-ish activity reads take — limit/offset included (see the list's key). */
export type MCPActivityFilter = QueryInput<TrpcClient['mcp']['getActivity']['query']>;
export type MCPActivityListRow = Awaited<
  ReturnType<TrpcClient['mcp']['getActivity']['query']>
>[number];
export type MCPActivityDetail = Awaited<ReturnType<TrpcClient['mcp']['getActivityById']['query']>>;

/** The Footer's status-pill poll; the modal and the activity controller share the entry. */
const SETTINGS_POLL_MS = 10_000;
/** The reconciliation poll; pushes do the real work. */
const APPROVALS_POLL_MS = 15_000;
/** Both list-ish activity reads poll on the same 5s beat, as the operation log's do. */
const ACTIVITY_POLL_MS = 5_000;
/** The storage figure moves slowly, so it polls at half the rate. */
const STORAGE_POLL_MS = 10_000;

export const mcpSettingsQuery = defineQuery({
  id: 'mcp.getSettings',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.getSettings.query(undefined, { signal }),
  refetchInterval: SETTINGS_POLL_MS,
  staleTime: 5 * 60 * 1000
});

/** One row per category, apart from the settings poll. */
export const mcpToolCategoriesQuery = defineQuery({
  id: 'mcp.listToolCategories',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.listToolCategories.query(undefined, { signal })
});

/** Reachable tools per Permissions row; switchboard writes invalidate it. */
export const mcpPermissionTiersQuery = defineQuery({
  id: 'mcp.listPermissionTiers',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.listPermissionTiers.query(undefined, { signal })
});

/**
 * `staleTime: 0`: a stale queue offers expired approvals. Pushes upsert; the 15s poll catches
 * drops.
 * `structuralShare` keeps the array, so countdowns do not re-arm.
 */
export const mcpPendingApprovalsQuery = defineQuery({
  id: 'mcp.listPendingApprovals',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.listPendingApprovals.query(undefined, { signal }),
  refetchInterval: APPROVALS_POLL_MS,
  staleTime: 0
});

/** One page by the whole filter; the push invalidates rather than placing a row per key. */
export const mcpActivityListQuery = defineQuery({
  id: 'mcp.getActivity',
  key: (filter: MCPActivityFilter | undefined) => [filter],
  fetcher: ({ signal, deps }, filter: MCPActivityFilter | undefined) =>
    deps.trpc.mcp.getActivity.query(filter, { signal }),
  refetchInterval: ACTIVITY_POLL_MS
});

/** The total without limit and offset, so paging does not refetch it. */
export const mcpActivityCountQuery = defineQuery({
  id: 'mcp.activityCount',
  key: (filter: MCPActivityFilter | undefined) => [filter],
  fetcher: ({ signal, deps }, filter: MCPActivityFilter | undefined) =>
    deps.trpc.mcp.activityCount.query(filter, { signal }),
  refetchInterval: ACTIVITY_POLL_MS
});

/** No poll: the push writes this entry when a pending row resolves. */
export const mcpActivityDetailQuery = defineQuery({
  id: 'mcp.getActivityById',
  key: (id: string) => [id],
  fetcher: ({ signal, deps }, id: string) => deps.trpc.mcp.getActivityById.query(id, { signal })
});

/** From the whole table, not the page. */
export const mcpActivityToolsQuery = defineQuery({
  id: 'mcp.activityDistinctTools',
  key: (filter: MCPActivityFilter | undefined) => [filter],
  fetcher: ({ signal, deps }, filter: MCPActivityFilter | undefined) =>
    deps.trpc.mcp.activityDistinctTools.query(filter, { signal }),
  refetchInterval: ACTIVITY_POLL_MS
});

/** Every client in the trail; one name means no filter. */
export const mcpActivityClientsQuery = defineQuery({
  id: 'mcp.activityDistinctClients',
  key: (filter: MCPActivityFilter | undefined) => [filter],
  fetcher: ({ signal, deps }, filter: MCPActivityFilter | undefined) =>
    deps.trpc.mcp.activityDistinctClients.query(filter, { signal }),
  refetchInterval: ACTIVITY_POLL_MS
});

/** Has anything been recorded? Its own id, since the count query polls. */
export const mcpActivityGateCountQuery = defineQuery({
  id: 'mcp.activityCount:gate',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.activityCount.query(undefined, { signal })
});

/** Bytes the audit table occupies — the settings section's size line. */
export const mcpActivityStorageSizeQuery = defineQuery({
  id: 'mcp.activityStorageSize',
  key: () => [],
  fetcher: ({ signal, deps }) => deps.trpc.mcp.activityStorageSize.query(undefined, { signal }),
  refetchInterval: STORAGE_POLL_MS
});
