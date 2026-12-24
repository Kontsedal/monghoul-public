/**
 * The provider-query tab: a draft of native SQL on a SQL profile. Its row holds `ProviderTabData`;
 * the server decodes it in `sidecar/workspace/tabs/providerTabData.ts`.
 */

import type { ChartConfig } from '../chart/chartConfig';
import type { BaseTab } from '../tabTypes';
import type { ClickhouseLocator } from './clickhouse/clickhouseLocator';
import type { PostgresqlLocator, PostgresqlRelationKind } from './postgresql/postgresqlLocator';
import type { SqlExplainRequest } from './sql/sqlExplain';
import type { SqlProviderId, SqlRequest } from './sql/sqlRequest';
import type { SqlResult } from './sql/sqlResult';
import type { SqliteLocator } from './sqlite/sqliteLocator';

/** The relation a Browse draft came from: a table, a view, a materialized or a foreign table. */
export type PostgresqlRelationLocator = Extract<PostgresqlLocator, { name: string }> & {
  kind: PostgresqlRelationKind;
};

/** A ClickHouse object a Browse draft came from: a table, a view or a dictionary. */
export type ClickhouseObjectLocator = Extract<ClickhouseLocator, { name: string }>;

/** What Browse opens: a PostgreSQL relation or a ClickHouse object. */
/** A SQLite table or view a Browse draft came from. */
export type SqliteBrowseLocator = SqliteLocator & { kind: 'table' | 'view' };

/** A relation the transfer windows, Generate Data and Schema take. */
export type BrowseLocator =
  PostgresqlRelationLocator | ClickhouseObjectLocator | SqliteBrowseLocator;

/** The database a locator names: SQLite's main file is `main`. */
export const browseDatabaseOf = (locator: BrowseLocator): string =>
  locator.providerId === 'sqlite' ? 'main' : locator.database;

export type DraftSourceLocator = BrowseLocator | SqliteBrowseLocator;

/** The result table's state, which the grid writes. */
export interface ProviderTableState {
  columnOrder: string[];
  columnWidths: Record<string, number>;
  pinnedColumns: string[];
  pageSize: number;
  /** The result signature this state belongs to; another signature's state is not applied. */
  columnSignature?: string;
}

export type ProviderResultView = 'table' | 'raw' | 'chart';

/** The preview drawer's state, as a MongoDB tab's `previewDrawer`: open or closed, its width. */
export interface ProviderPreviewDrawer {
  open: boolean;
  /** In pixels. */
  width: number;
}

export interface ProviderEditorState {
  selectionStart: number;
  selectionEnd: number;
  scrollTop: number;
}

/** Why a stored provider tab cannot be edited. */
export type ProviderTabUnavailable = 'version' | 'provider' | 'request';

/** A stored result this build cannot show; its row stays. */
export type UnavailableProviderResult = { unavailable: 'version' | 'invalid' };

export type ProviderQueryTab = BaseTab & {
  type: 'provider-query';
  connectionId: string;
  /** The SQL engine: the tab's request and result are of this engine. */
  providerId: SqlProviderId;
  /** The SQL source and its target. Only `request.text` holds the SQL. */
  request: SqlRequest;
  /** Each saved change of the request raises it by one. */
  requestRevision: number;
  /** The relation a Browse draft came from. It is context, never the identity of a write. */
  originResource?: DraftSourceLocator;
  /** An assistant opened it. Write-once, like `QueryTab.origin`. */
  origin?: 'user' | 'mcp';
  /** The server's row cap for a run. */
  resultLimit: number;
  /** The result view: the grid, the raw JSON, or the chart. */
  view: ProviderResultView;
  table: ProviderTableState;
  /** The chart's configuration, by the chart's field names of the columns. */
  chart?: ChartConfig;
  editorState?: ProviderEditorState;
  /** The result fills the tab or the window, as a query tab's can. */
  resultFullscreen?: 'tab' | 'window';
  /** The editor's share in percent, set by a drag; without it the editor fits its code. */
  editorSplitSize?: number;
  /** The preview drawer of the focused row: open or closed, and its width, as MongoDB's. */
  previewDrawer?: ProviderPreviewDrawer;
  favoriteId?: string;
  /** `request.text` then holds the stored source, and no write changes the row. */
  unavailable?: ProviderTabUnavailable;
  /** The last run's stored result; `tab.get` carries it, the workspace shell does not. */
  result?: SqlResult | UnavailableProviderResult;
  /** The run in flight, while one runs. */
  execution?: ProviderTabExecution;
};

/** The executing mark of a provider tab: the run's operation and when it started. */
export interface ProviderTabExecution {
  operationId: string;
  /** ISO 8601. */
  startedAt: string;
  /** The request revision the run read, for the result a restart writes. */
  requestRevision?: number;
  /** A restart answers a writing script as unknown, never "run it again". */
  script?: 'read' | 'write';
}

/**
 * The run's own result. Source position = `sourceStartUtf16 + p - prefixUtf16`, where the prefix
 * is Explain's (0 for a Run).
 */
export interface ProviderRunAnswer {
  operationId: string;
  /** `unknown`: a write whose COMMIT went out with no reply. */
  status: 'success' | 'error' | 'cancelled' | 'unknown' | 'rejected';
  result: SqlResult;
  statement: {
    sourceStartUtf16: number;
    sourceEndUtf16: number;
    prefixUtf16: number;
    /** What Explain asked for; absent for a Run and for an engine that names none. */
    explain?: SqlExplainRequest;
  };
}

/** What `providerTabs.updateRequest` answers. */
export type ProviderRequestSave =
  | { status: 'saved'; requestRevision: number }
  | {
      status: 'conflict';
      code: 'REQUEST_CONFLICT';
      requestRevision: number;
      request: SqlRequest;
    };

/** The server's row cap and the local page size a new tab starts with. */
export const PROVIDER_TAB_RESULT_LIMIT = 1000;

/** A run on open that was skipped; the window shows nothing. */
export const AUTO_RUN_SKIPPED_TEXT = 'This query does not run on open. Press Run to run it.';
export const PROVIDER_TAB_PAGE_SIZE = 100;
