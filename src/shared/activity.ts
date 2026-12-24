/**
 * The operation log record of any provider; strict schemas in
 * `sidecar/operations/activity/activitySchema.ts`.
 */
import type { ClickhouseLocator } from './providers/clickhouse/clickhouseLocator';
import type { PostgresqlLocator } from './providers/postgresql/postgresqlLocator';

/** The stored lifecycle state. `queued` and `running` are active; the rest are terminal. */
export type ActivityState =
  'queued' | 'running' | 'success' | 'error' | 'cancelled' | 'unknown' | 'interrupted';

export const ACTIVE_STATES: readonly ActivityState[] = ['queued', 'running'];

/** Who the work is for. `system` is driver recovery with no user or MCP operation behind it. */
export type ActivityOrigin = 'user' | 'mcp' | 'system';

/** Where an attempt failed, from the error's code; `unknown` when none matches. */
export const CONNECTION_STAGES = [
  'resolving',
  'tunnel',
  'tcp',
  'tls',
  'auth',
  'select-target',
  'connect',
  'unknown'
] as const;

export type ConnectionStage = (typeof CONNECTION_STAGES)[number];

/** Why it ended or started when the state does not say. */
export type ActivityReason = 'superseded' | 'restart' | 'connection-lost' | 'retry';

/** A write's outcome, which a failed or late call cannot overwrite. */
export type ActivityWriteOutcome =
  'not-dispatched' | 'rolled-back' | 'committed' | 'unknown' | 'pending';

/** The native target of a saved profile: no secret, no endpoint, no absolute local path. */
export type ActivityNativeTarget =
  | { providerId: 'mongodb'; database?: string; collection?: string }
  | { providerId: 'postgresql'; locator: PostgresqlLocator }
  | { providerId: 'clickhouse'; locator: ClickhouseLocator };

/** A saved target keeps the profile id after a delete; pre-2.1 legacy rows may have `null`. */
export type SafeActivityTarget =
  | {
      kind: 'saved';
      version: 1;
      profileId: string | null;
      configRevision?: number;
      label: string;
      native?: ActivityNativeTarget;
    }
  | { kind: 'unsaved-test'; version: 1; providerId: string; label: string }
  | { kind: 'app'; version: 1; label?: string };

interface ActivityError {
  code: string;
  sqlState?: string;
  /** A connection row's is a `ConnectionStage`; an older row's is free text. */
  phase?: string;
  message: string;
}

/** Decimal counts as text: a count can exceed a JavaScript number. */
export interface ActivityCounts {
  returned?: string;
  affected?: string;
  bytes?: string;
}

export type CaptureState = 'stored' | 'suppressed' | 'unavailable';

/** Format, file base name (never the folder), collections and copy destination. */
export interface ActivityTransfer {
  format?: string;
  fileName?: string;
  /** Decimal counts, as text: the collections moved; an import's failed and duplicate documents. */
  collections?: string;
  failed?: string;
  duplicates?: string;
  /** A Redis import's end in words: the counts and the lines to fix, never a key. */
  endText?: string;
  destination?: {
    profileId: string | null;
    label?: string;
    database?: string;
    collection?: string;
  };
}

export interface OperationActivity {
  version: 1;
  logId: string;
  /** A legacy row has no operation ID; it reads as its log ID. */
  operationId: string;
  parentOperationId: string | null;
  providerId: string | null;
  category: string;
  action: string;
  origin: ActivityOrigin;
  source: string;
  connectionId: string | null;
  targetSnapshot: SafeActivityTarget;
  state: ActivityState;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  writeOutcome?: ActivityWriteOutcome;
  summary: string;
  error?: ActivityError;
  counts?: ActivityCounts;
  capture: { request: CaptureState; response: CaptureState };
  /** True when the stored record is a version or shape this build cannot read in full. */
  detailUnavailable?: boolean;
  /** True when the owner left out phases past the step caps. */
  stepsTruncated?: boolean;
  /** The display fields cut to their bounds. */
  truncated?: { label?: boolean; message?: boolean };
  /** An administration write's description. */
  command?: string;
  transfer?: ActivityTransfer;
  /** A rename's new name. */
  renamedTo?: ActivityRenamed;
  reason?: ActivityReason;
  /** A reconnect's number, from 1. */
  attempt?: number;
}

/** What a rename named as the new name: a database, a collection, or both. */
export interface ActivityRenamed {
  database?: string;
  collection?: string;
}

/** The longest request preview a list row carries. */
export const REQUEST_PREVIEW_CHARS = 512;

/** The record and its stored request's start; administration commands have none. */
export interface ActivityRow extends OperationActivity {
  requestPreview?: string;
  /** The row's visible children, such as a query's connection attempts. */
  children?: ActivityChildren;
}

/** How many children a row has, and how many failed and still run. */
export interface ActivityChildren {
  total: number;
  failed: number;
  running: number;
}

/** Counts per state, category and origin, each under the filter less its own field. */
export interface ActivityFacetCounts {
  total: number;
  states: Record<string, number>;
  categories: Record<string, number>;
  origins: Record<string, number>;
}

/** One phase of an operation. Times in ms. */
export interface ActivityStep {
  sequence: number;
  phase: string;
  startedAt: number;
  finishedAt: number | null;
  outcome: string | null;
}

/** All optional; `from` and `to` in ms, inclusive. `roots` shows children under their parent. */
export interface ActivityFilter {
  providers?: string[];
  categories?: string[];
  actions?: string[];
  states?: ActivityState[];
  origins?: ActivityOrigin[];
  connectionId?: string;
  target?: { database?: string; collection?: string };
  from?: number;
  to?: number;
  text?: string;
  mode?: 'roots' | 'all';
  parentOperationId?: string;
}

/** Pass `boundary` back with `nextCursor`, so new records do not move pages. */
export interface ActivityPage {
  rows: ActivityRow[];
  nextCursor: string | null;
  boundary: string | null;
}

/** The request a detail shows: a native request as the provider keeps it. */
export interface ActivityRequest {
  version: 1;
  providerId: string;
  kind?: string;
  database?: string;
  /** A SQL request's search path, `null` for the server's default. */
  schema?: string | null;
  text: string;
}

/** A record with its capture; the parent's id when visible, else `unavailable`. */
export interface ActivityDetail {
  activity: OperationActivity;
  request?: ActivityRequest;
  response?: unknown;
  parent?: { logId: string } | 'unavailable';
  /** A pre-2.1 row's `result_metadata`; paths cut to base names. */
  legacyMetadata?: unknown;
}

/** The values the filter can offer, in the visible scope. */
export interface ActivityFacets {
  providers: string[];
  categories: string[];
  connections: { id: string; label: string }[];
  databases: string[];
  collections: string[];
}

/** What a clear removes, or removed: the records and their steps. */
export interface ActivityClearSummary {
  records: number;
  steps: number;
}

/** The byte bounds of the stored display fields and steps. */
export const ACTIVITY_BOUNDS = {
  labelBytes: 256,
  messageBytes: 4 * 1024,
  metadataBytes: 32 * 1024,
  steps: 64,
  stepBytes: 32 * 1024
} as const;
