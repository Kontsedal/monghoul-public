/**
 * The checks of a query export before any file: an open SQL draft, not under an
 * assistant's review, whose shown result is the one the window exports, at the saved revision,
 * with the place of its statement. The engine plans that statement again with writes off, and
 * only a read that returns rows exports: an EXPLAIN shows a plan, and a write never runs here.
 */

import type { SqlParameter } from '@shared/providers/sql/sqlRequest';
import { withoutRowLimit } from '@shared/providers/sql/sqlRowLimit';
import { withoutSqliteRowLimit } from '@shared/providers/sqlite/sqliteRowLimit';
import { TRPCError } from '@trpc/server';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import { SqlSelectionError, StatementNotSupportedError } from '../../providers/providerUnavailable';
import type { SqlProviders } from '../../providers/sql/run/sqlProviders';
import type { SqlTableEngine } from '../../providers/sql/transfer/sqlTableEntry';
import type { WorkspaceModel } from '../../workspace/workspaceModel';

export const RESULT_CHANGED_TEXT =
  'The result changed since the export began. Export again from the result on screen.';
const NO_PLACE_TEXT =
  'This result does not hold its statement. Run the query again, then export all rows.';
export const QUERY_CHANGED_TEXT =
  'The query changed since this result. Run it again, then export all rows.';
export const NOT_ROWS_TEXT = 'Export runs a query that returns rows. EXPLAIN shows a plan.';
export const READS_ONLY_TEXT = 'Export all rows runs a read only. Run a write from the editor.';
export const OPEN_TRANSACTION_EXPORT_TEXT =
  'All rows reads in a new snapshot, which does not see the open transaction. Commit or roll it back first.';
const UNDER_REVIEW_EXPORT_TEXT =
  "An assistant's query waits for your review. Approve or decline it first.";

export interface SqlQueryExportRouteDeps {
  workspaceModel: Pick<WorkspaceModel, 'getTab'>;
  sqlProviders: SqlProviders;
  approvalBroker?: Pick<ApprovalBroker, 'findByTabId'>;
}

/** What the export reads, from the checked tab and its plan. */
export interface CheckedQueryExport {
  connectionId: string;
  providerId: SqlTableEngine;
  text: string;
  database: string;
  schema: string | null;
  parameters: SqlParameter[];
}

export async function checkQueryExport(
  deps: SqlQueryExportRouteDeps,
  input: { tabId: string; resultOperationId: string }
): Promise<CheckedQueryExport> {
  const tab = await deps.workspaceModel.getTab(input.tabId);
  if (tab?.type !== 'provider-query' || tab.unavailable) {
    throw new TRPCError({ code: 'NOT_FOUND', message: `Provider tab ${input.tabId} not found` });
  }
  if (deps.approvalBroker?.findByTabId(tab.id)?.status === 'pending') {
    throw new TRPCError({ code: 'FORBIDDEN', message: UNDER_REVIEW_EXPORT_TEXT });
  }
  const result = tab.result && 'operationId' in tab.result ? tab.result : undefined;
  if (result?.operationId !== input.resultOperationId) {
    throw new TRPCError({ code: 'CONFLICT', message: RESULT_CHANGED_TEXT });
  }
  if (!result.statement) throw new TRPCError({ code: 'BAD_REQUEST', message: NO_PLACE_TEXT });
  if (result.requestRevision !== tab.requestRevision) {
    throw new TRPCError({ code: 'CONFLICT', message: QUERY_CHANGED_TEXT });
  }
  const providerId = tab.providerId;
  const run = deps.sqlProviders.of(providerId)?.run;
  if (
    !run ||
    (providerId !== 'postgresql' && providerId !== 'clickhouse' && providerId !== 'sqlite')
  ) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: `${tab.providerId} has no query export` });
  }
  // The tab's transaction holds changes and settings a new snapshot cannot see:
  // the export waits for its commit or rollback.
  if (run.session?.active(tab.id)) {
    throw new TRPCError({ code: 'CONFLICT', message: OPEN_TRANSACTION_EXPORT_TEXT });
  }
  const { sourceStartUtf16, sourceEndUtf16 } = result.statement;
  // All rows writes every row of the query: its own LIMIT, OFFSET and FETCH go, as MongoDB's All
  // matching drops `.limit()` and `.skip()`. A cap inside brackets stays.
  const source = tab.request.text;
  const slice = source.slice(sourceStartUtf16, sourceEndUtf16);
  // SQLite's own lexer reads its text.
  const statement =
    providerId === 'sqlite' ? withoutSqliteRowLimit(slice) : withoutRowLimit(slice, providerId);
  const plan = await run
    .plan(
      source.slice(0, sourceStartUtf16) + statement + source.slice(sourceEndUtf16),
      {
        selectionStart: sourceStartUtf16,
        selectionEnd: sourceStartUtf16 + statement.length,
        cursorOffset: sourceStartUtf16
      },
      { explain: false, parameters: tab.request.parameters, writes: false }
    )
    .catch((error: unknown) => {
      if (error instanceof SqlSelectionError || error instanceof StatementNotSupportedError) {
        throw new TRPCError({ code: 'BAD_REQUEST', message: error.message, cause: error });
      }
      throw error;
    });
  if (plan.facts.statementClass !== 'read') {
    throw new TRPCError({ code: 'BAD_REQUEST', message: READS_ONLY_TEXT });
  }
  if (plan.facts.command.toUpperCase().startsWith('EXPLAIN')) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: NOT_ROWS_TEXT });
  }
  return {
    connectionId: tab.connectionId,
    providerId,
    text: plan.text,
    database: tab.request.database,
    schema: tab.request.schema,
    // PostgreSQL binds the plan's values in order, SQLite the values the statement names;
    // ClickHouse names its own from the text.
    parameters: providerId === 'clickhouse' ? tab.request.parameters : (plan.bind ?? [])
  };
}
