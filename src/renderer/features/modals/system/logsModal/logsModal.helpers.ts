/**
 * The pure half of the logs modal: constants, option sets and derivations. The view imports
 * constants from here.
 */

import type {
  ActivityDetail,
  ActivityRow,
  ActivityState
} from '@renderer/data/queries/operationLogs';
import { READ_LABEL, RISK_LABEL } from '@renderer/features/aiActivity/mcpRiskLabels';
import type { ChoiceOption } from '@renderer/platform/viewTypes';
import type { MCPApprovalDecision } from '@shared/mcp/mcpActivity';
import {
  CLICKHOUSE_DISPLAY_NAME,
  POSTGRESQL_DISPLAY_NAME,
  REDIS_DISPLAY_NAME,
  SQLITE_DISPLAY_NAME
} from '@shared/providers/providerTypes';
import { REDACTED } from '@shared/query/queryRedaction';

/** 50 MB — above this the modal shows the "High storage usage" warning. */
export const STORAGE_WARNING_BYTES = 50 * 1024 * 1024;

/** Rows per page. Fixed; the modal has never exposed a control for it. */
export const PAGE_SIZE = 50;
/** The longest search the activity filter takes. */
export const SEARCH_TEXT_MAX = 256;

/** How long the search box waits before it becomes a query filter. */
export const SEARCH_DEBOUNCE_MS = 300;

/** How often `now` is re-read so relative time-range filters stay honest. */
export const NOW_TICK_MS = 30_000;

/** What the "Server Logs" button asks the sidecar for: 1 MiB, the router's max. */
export const SERVER_LOG_MAX_BYTES = 1_048_576;

/** Just enough of a connection for the two derivations below. */
export interface ConnectionOptionSource {
  id: string;
  name: string;
  color?: string | null;
}

/**
 * Labels by `category.action`, in the type filter's order. A legacy row keeps its old type's label.
 */
export const TYPE_LABELS: Record<string, string> = {
  'query.execute': 'Query',
  'transfer.export': 'Export',
  'transfer.import': 'Import',
  'transfer.copy': 'Copy',
  'transfer.generate': 'Generate',
  'administration.create': 'Create',
  'administration.rename': 'Rename',
  'administration.drop': 'Delete',
  'administration.index': 'Index',
  'administration.users': 'Users',
  'administration.other': 'Other',
  'mutation.apply': 'Document change',
  // The connection and catalog rows.
  // A verb, as the other connection types are.
  'connection.test': 'Test connection',
  'connection.open': 'Connect',
  'connection.reconnect': 'Reconnect',
  'connection.disconnect': 'Disconnect',
  'catalog.list': 'Load objects',
  'catalog.refresh': 'Refresh objects',
  'catalog.describe': 'Read details'
};

/** The filter value covering every action of a multi-action category. */
export const CATEGORY_LABELS: Record<string, string> = {
  connection: 'All connection work',
  catalog: 'All catalog work',
  transfer: 'All transfers',
  administration: 'All administration'
};

/** The categories in the type filter's order. */
export const CATEGORY_ORDER = [
  'query',
  'mutation',
  'connection',
  'catalog',
  'transfer',
  'administration'
] as const;

/** The type filter's value for each type an older release named: a place kept earlier holds one. */
const LEGACY_TYPE_FILTER: Record<string, string> = {
  query: 'query.execute',
  export: 'transfer.export',
  import: 'transfer.import',
  copy: 'transfer.copy',
  rename: 'administration.rename',
  delete: 'administration.drop',
  create: 'administration.create',
  other: 'administration.other'
};

/** The filter for a stored value: a type, a category, an old type by its new name, or all. */
export function typeFilterOf(value: string | undefined): string {
  if (value === undefined || value === 'all') return 'all';
  if (TYPE_LABELS[value] || CATEGORY_LABELS[value]) return value;
  return LEGACY_TYPE_FILTER[value] ?? 'all';
}

/** The category of a type filter value: `connection` for `connection` and `connection.open`. */
export function typeCategoryOf(value: string): string | undefined {
  if (value === 'all') return undefined;
  return value.split('.')[0];
}

/** The type of a record in words; a pair the modal does not know reads as its action. */
export function getActivityTypeLabel(row: Pick<ActivityRow, 'category' | 'action'>): string {
  const label = TYPE_LABELS[`${row.category}.${row.action}`];
  if (label) return label;
  if (row.action === 'unknown') return 'Unknown';
  return row.action.charAt(0).toUpperCase() + row.action.slice(1);
}

/** The "Attempts of" chip's words for a summary that starts with the type key. */
export function parentChipLabel(summary: string): string {
  const match = /^([a-z]+\.[a-z]+)(?::\s*(.*))?$/s.exec(summary);
  const label = match?.[1] ? TYPE_LABELS[match[1]] : undefined;
  if (!label) return summary;
  return match?.[2] ? `${label}: ${match[2]}` : label;
}

/** The six states the modal shows: `queued` and `running` read as one. */
export const DISPLAY_STATES = [
  'running',
  'success',
  'error',
  'cancelled',
  'interrupted',
  'unknown'
] as const;
export type DisplayState = (typeof DISPLAY_STATES)[number];

export const STATE_LABEL: Record<DisplayState, string> = {
  running: 'Running',
  success: 'Success',
  error: 'Error',
  cancelled: 'Cancelled',
  interrupted: 'Interrupted',
  unknown: 'Unknown outcome'
};

export function displayState(state: ActivityState): DisplayState {
  return state === 'queued' ? 'running' : state;
}

/** The stored states one shown state filters on. */
export function statesOf(state: DisplayState): ActivityState[] {
  return state === 'running' ? ['queued', 'running'] : [state];
}

/** An active record: its work still runs, so it has no delete and no tick. */
export function isActive(row: Pick<ActivityRow, 'state'>): boolean {
  return row.state === 'queued' || row.state === 'running';
}

/** Its group still runs, so the server keeps it and the row has no delete or tick. */
export function hasActiveWork(row: Pick<ActivityRow, 'state' | 'children'>): boolean {
  return isActive(row) || (row.children?.running ?? 0) > 0;
}

/** Colour per shown state, as CSS custom properties. */
export function getStatusColor(state: ActivityState | DisplayState): string {
  switch (displayState(state as ActivityState)) {
    case 'success':
      return 'var(--color-success)';
    case 'error':
      return 'var(--color-error)';
    case 'cancelled':
    case 'interrupted':
    case 'unknown':
      return 'var(--color-warning)';
    case 'running':
      return 'var(--color-info)';
    default:
      return 'var(--color-foreground-tertiary)';
  }
}

/** Where a record ran: the connection's name, and the database and collection when it has them. */
export function activityTarget(row: Pick<ActivityRow, 'targetSnapshot'>): {
  connectionName: string;
  database?: string;
  collection?: string;
  /** A PostgreSQL target's schema, when its locator names one. */
  schema?: string;
} {
  const target = row.targetSnapshot;
  const connectionName = target.label ?? '';
  if (target.kind !== 'saved' || !target.native) return { connectionName };
  if (target.native.providerId === 'mongodb') {
    return {
      connectionName,
      ...(target.native.database ? { database: target.native.database } : {}),
      ...(target.native.collection ? { collection: target.native.collection } : {})
    };
  }
  const { locator } = target.native;
  return {
    connectionName,
    database: locator.database,
    ...('schema' in locator && locator.schema ? { schema: locator.schema } : {}),
    // A table's export names its table, in the collection's place.
    ...('name' in locator && locator.name ? { collection: locator.name } : {})
  };
}

/**
 * Only a query with a stored request can be compared; the row and `handleDiffSelect` share this
 * rule.
 */
export function canCompare(row: Pick<ActivityRow, 'category' | 'requestPreview'>): boolean {
  return row.category === 'query' && !!row.requestPreview;
}

/** Whether a logged request is a SQL engine's (PostgreSQL's, ClickHouse's or SQLite's). */
export const isSqlProvider = (providerId: string | null | undefined): boolean =>
  providerId === 'postgresql' || providerId === 'clickhouse' || providerId === 'sqlite';

/** Whether a logged request is a command engine's: Redis's. */
export const isCommandProvider = (providerId: string | null | undefined): boolean =>
  providerId === 'redis';

/** MongoDB code, or a SQL read whose connection still exists. Opening never runs it. */
export function canOpenAsDraft(detail: ActivityDetail | undefined | null): boolean {
  const category = detail?.activity.category;
  // A grid apply's row holds its placeholder SQL: it opens as a SQL draft too.
  if (category === 'mutation') {
    return isSqlProvider(detail?.request?.providerId) && !!detail?.activity.connectionId;
  }
  if (category !== 'query' || !detail) return false;
  const providerId = detail.request?.providerId;
  // A Redis command opens a console of its profile, which runs nothing.
  if (isSqlProvider(providerId) || isCommandProvider(providerId)) {
    return !!detail.activity.connectionId;
  }
  return providerId === 'mongodb';
}

/** What the detail pane offers for a record. */
export interface DetailActions {
  /** Open as draft: a query's or a grid write's stored request. */
  openDraft: boolean;
  /** Open connection settings: a connection or catalog row of a saved profile that exists. */
  openSettings: boolean;
  /** Copy summary: the type, the state, the stage and the stored message. */
  copySummary: boolean;
  /** Show attempts for this connection: the Connections view on the row's profile. */
  showAttempts: boolean;
}

/** The engines whose connection form this build has (`openProfileEditor.ts`). */
const EDITABLE_PROVIDERS = new Set(['mongodb', 'postgresql', 'clickhouse', 'sqlite', 'redis']);

/** The detail's actions by category; connection and catalog rows have no request to reopen. */
export function detailActions(
  row: Pick<ActivityRow, 'category' | 'targetSnapshot' | 'connectionId' | 'providerId'>,
  detail: ActivityDetail | undefined | null,
  profileExists: (profileId: string) => boolean
): DetailActions {
  const target = row.targetSnapshot;
  if (target.kind === 'unsaved-test') {
    return { openDraft: false, openSettings: false, copySummary: true, showAttempts: false };
  }
  if (row.category === 'connection' || row.category === 'catalog') {
    const profileId = target.kind === 'saved' ? target.profileId : null;
    return {
      openDraft: false,
      openSettings:
        profileId !== null &&
        profileExists(profileId) &&
        EDITABLE_PROVIDERS.has(row.providerId ?? ''),
      copySummary: true,
      showAttempts: row.connectionId !== null
    };
  }
  return {
    openDraft: canOpenAsDraft(detail),
    openSettings: false,
    copySummary: false,
    showAttempts: false
  };
}

/** The note of a draft whose logged text had values redacted. */
export const REDACTED_DRAFT_TEXT = `Values in this query were redacted when it was logged. Replace ${REDACTED} before you run it.`;

/** Whether a logged text had values redacted (`redactSqlText`, `redactCode`). */
export function isRedactedText(text: string): boolean {
  return text.includes(REDACTED);
}

/** The database type filter's choices: the types the logs hold, and the one picked. */
export function providerOptions(ids: readonly string[], selected: string): ChoiceOption[] {
  const all = selected !== 'all' && !ids.includes(selected) ? [...ids, selected] : [...ids];
  return [
    { value: 'all', label: 'All Database Types' },
    ...all.map((id) => ({ value: id, label: PROVIDER_NAMES[id] ?? id }))
  ];
}

const PROVIDER_NAMES: Record<string, string> = {
  mongodb: 'MongoDB',
  postgresql: POSTGRESQL_DISPLAY_NAME,
  clickhouse: CLICKHOUSE_DISPLAY_NAME,
  sqlite: SQLITE_DISPLAY_NAME,
  redis: REDIS_DISPLAY_NAME
};

/** A legacy row's metadata, or a new record's counts, transfer facts, outcome and command tag. */
export function detailMetadata(detail: ActivityDetail | undefined | null): unknown {
  if (!detail) return undefined;
  if (detail.legacyMetadata !== undefined) return detail.legacyMetadata;
  const { counts, transfer, writeOutcome, renamedTo, command, category } = detail.activity;
  const facts = {
    ...(category === 'query' && command ? { command } : {}),
    ...(counts ? { counts } : {}),
    ...(transfer ? { transfer } : {}),
    ...(writeOutcome ? { writeOutcome } : {}),
    ...(renamedTo ? { renamedTo } : {})
  };
  return Object.keys(facts).length > 0 ? facts : undefined;
}

/**
 * The start of a relative range, floored to the minute: the start is part of the list query's key,
 * and the 30 s ticker would otherwise mint a new key, and a loading flash, twice a minute.
 */
export function startDateFor(timeRange: string, now: number): Date | undefined {
  if (timeRange === 'all') return undefined;
  const minute = 60 * 1000;
  const flooredNow = Math.floor(now / minute) * minute;
  switch (timeRange) {
    case '1h':
      return new Date(flooredNow - 60 * minute);
    case '24h':
      return new Date(flooredNow - 24 * 60 * minute);
    case '7d':
      return new Date(flooredNow - 7 * 24 * 60 * minute);
    case '30d':
      return new Date(flooredNow - 30 * 24 * 60 * minute);
    default:
      return undefined;
  }
}

/** Every engine's connections; a picked connection that is gone stays, labelled from the log. */
export function connectionOptions(
  connections: ConnectionOptionSource[] | undefined,
  selected = 'all',
  loggedLabels: readonly { id: string; label: string }[] = []
): ChoiceOption[] {
  const options: ChoiceOption[] = [{ value: 'all', label: 'All Connections' }];
  if (connections) {
    connections.forEach((conn) => {
      options.push({ value: conn.id, label: conn.name, color: conn.color ?? undefined });
    });
  }
  if (selected !== 'all' && !options.some((option) => option.value === selected)) {
    const logged = loggedLabels.find((entry) => entry.id === selected)?.label;
    options.push({
      value: selected,
      label: logged ? `${logged} (deleted)` : 'Deleted connection'
    });
  }
  return options;
}

/** Connection id → colour, for the dot on each log row. */
export function connectionColorMap(
  connections: ConnectionOptionSource[] | undefined
): Record<string, string | undefined> {
  const map: Record<string, string | undefined> = {};
  if (connections) {
    connections.forEach((conn) => {
      map[conn.id] = conn.color ?? undefined;
    });
  }
  return map;
}

/** From their own query, not the loaded page. */
export function collectionOptions(names: string[] | undefined): ChoiceOption[] {
  const options: ChoiceOption[] = [{ value: 'all', label: 'All Collections' }];
  for (const name of names ?? []) {
    options.push({ value: name, label: name });
  }
  return options;
}

export const TIME_RANGE_OPTIONS: ChoiceOption[] = [
  { value: 'all', label: 'All Time' },
  { value: '1h', label: 'Last Hour' },
  { value: '24h', label: 'Last 24 Hours' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '30d', label: 'Last 30 Days' }
];

export const RETENTION_OPTIONS: ChoiceOption[] = [
  { value: '100', label: '100' },
  { value: '250', label: '250' },
  { value: '500', label: '500' },
  { value: '1000', label: '1,000' },
  { value: '2000', label: '2,000' },
  { value: '5000', label: '5,000' },
  { value: '-1', label: 'Unlimited' }
];

export const RESPONSE_MODE_OPTIONS: ChoiceOption[] = [
  { value: 'none', label: 'None' },
  { value: 'stripped', label: 'Stripped' },
  { value: 'full', label: 'Full' }
];

export const RESPONSE_MAX_SIZE_OPTIONS: ChoiceOption[] = [
  { value: '5', label: '5 KB' },
  { value: '10', label: '10 KB' },
  { value: '25', label: '25 KB' },
  { value: '50', label: '50 KB' },
  { value: '100', label: '100 KB' },
  { value: '250', label: '250 KB' },
  { value: '500', label: '500 KB' },
  { value: '1000', label: '1 MB' }
];

/** Wire values for `origins`. `'user'` also matches NULL, every row from before 1.10.0. */
export const SOURCE_OPTIONS: ChoiceOption[] = [
  { value: 'all', label: 'All Sources' },
  { value: 'user', label: 'User' },
  { value: 'mcp', label: 'AI' },
  // Driver recovery with no user or AI work behind it: a reconnect, a failed background open.
  { value: 'system', label: 'Automatic' }
];

/**
 * Stored outcomes with the rows' words. `pending` covers both a waiting request and a running
 * approved operation, as the column does.
 */
export const AI_OUTCOME_OPTIONS: ChoiceOption[] = [
  { value: 'all', label: 'All Outcomes' },
  { value: 'success', label: 'Success' },
  { value: 'error', label: 'Failed' },
  { value: 'denied_scope', label: 'Refused' },
  { value: 'rejected', label: 'Declined' },
  { value: 'expired', label: 'Expired' },
  { value: 'unknown', label: 'Unknown outcome' },
  { value: 'pending', label: 'Waiting or running' }
];

export const AI_RISK_OPTIONS: ChoiceOption[] = [
  { value: 'all', label: 'All Risk' },
  { value: 'read', label: READ_LABEL },
  { value: 'write', label: RISK_LABEL.write },
  { value: 'destructive', label: RISK_LABEL.destructive }
];

/** "All Tools" plus one entry per tool name the trail mentions. */
export function toolOptions(names: string[] | undefined): ChoiceOption[] {
  const options: ChoiceOption[] = [{ value: 'all', label: 'All Tools' }];
  for (const name of names ?? []) {
    options.push({ value: name, label: name });
  }
  return options;
}

/** The rows' word for each decision: `rejected` reads `declined`. */
const APPROVAL_DECISION_WORD: Record<MCPApprovalDecision, string> = {
  approved: 'approved',
  rejected: 'declined',
  expired: 'expired'
};

/** `approved in 12s`, or the bare word with no latency. */
export function approvalChipLabel(
  decision: MCPApprovalDecision,
  latencyMs: number | undefined
): string {
  if (decision !== 'approved' || latencyMs === undefined) return APPROVAL_DECISION_WORD[decision];
  const seconds = Math.max(0, Math.round(latencyMs / 1000));
  return seconds < 60 ? `approved in ${seconds}s` : `approved in ${Math.round(seconds / 60)}m`;
}

/** Only an approval adds a fact; declined and expired say so in their outcome. */
export function showsApprovalOnRow(decision: MCPApprovalDecision | undefined): boolean {
  return decision === 'approved';
}

export const APPROVAL_DECISION_COLOR: Record<MCPApprovalDecision, string> = {
  approved: 'var(--color-success)',
  rejected: 'var(--color-warning)',
  expired: 'var(--color-warning)'
};
