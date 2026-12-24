/**
 * The export of a SQL draft's loaded result.
 *
 * The sidecar reads the result itself, by the draft and the operation that wrote it, and never
 * takes rows from the window. A result a later run replaced is refused with
 * `RESULT_CHANGED_TEXT`, as a MongoDB export of loaded rows is (`resultExportSource.ts`); a result
 * whose rows were not saved cannot export; a result that holds cut values exports only after the
 * user confirms, because the file then holds their start. Each export writes one log row,
 * `transfer` / `export` from the tab, with the row count.
 */
import { createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { CLICKHOUSE_PROVIDER_ID, SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import {
  asTabular,
  type SqlResult,
  type TabularSource,
  tabularOf
} from '@shared/providers/sql/sqlResult';
import {
  excelCell,
  type SqlExportFormat,
  sqlResultDelimited,
  sqlResultHasCut,
  sqlResultJson
} from '@shared/providers/sql/sqlResultExport';
import { TRPCError } from '@trpc/server';
import { nanoid } from 'nanoid';
import z from 'zod';
import { clickhouseTarget } from '../../operations/activity/clickhouseTarget';
import { postgresqlTarget } from '../../operations/activity/postgresqlTarget';
import { sqliteActivityTarget } from '../../operations/activity/sqliteTarget';
import type { ActivityFinish, OperationLogsService } from '../../operations/operationLogsService';
import { logger, serializeError } from '../../platform/logger';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { CSV_BOM } from './exportWriters';
import { writeThroughPart } from './partFile';
import { fileClosed, type QueryExportResult } from './queryResultExportService';
import { RESULT_CHANGED_TEXT } from './resultExportSource';

export const sqlResultExportInput = z.strictObject({
  tabId: z.string().min(1),
  operationId: z.string().min(1),
  format: z.enum(['csv', 'tsv', 'json', 'xlsx']),
  grant: z.string(),
  /** The user confirmed an export of a result that holds cut values. */
  acceptCut: z.boolean().optional()
});

export type SqlResultExportInput = z.infer<typeof sqlResultExportInput>;

/** The refusal of a result whose rows the profile kept off disk and this session no longer has. */
export const ROWS_NOT_SAVED_TEXT =
  "This result's rows were not saved, so they cannot be exported. Run the query again to export it.";

/** The refusal the window answers with a confirmation. */
export const CUT_VALUES_TEXT =
  'The result holds values cut at 1 MiB, and the file would hold only their start, with a cut label. Confirm to export it anyway.';

export interface SqlResultExportDeps {
  workspaceModel: Pick<WorkspaceModel, 'getTab' | 'isTabOpen'>;
  operationLogsModel: { owner: Pick<OperationLogsService, 'begin' | 'finish'> };
  /** The profile's name and revision, for the log row's target; a profile that is gone has none. */
  profileOf: (
    connectionId: string
  ) => Promise<{ name: string; configRevision: number } | undefined>;
}

/** The draft and its result, or a refusal before anything is written. */
async function resultOf(
  deps: SqlResultExportDeps,
  input: SqlResultExportInput
): Promise<{ tab: ProviderQueryTab; result: SqlResult }> {
  const stored = await deps.workspaceModel.getTab(input.tabId);
  if (stored?.type !== 'provider-query' || !(await deps.workspaceModel.isTabOpen(stored.id))) {
    throw new TRPCError({ code: 'NOT_FOUND', message: 'The query tab was closed.' });
  }
  // `getTab` already holds this session's rows of a profile that stores them off disk.
  const tab = stored as ProviderQueryTab;
  const result = tab.result;
  if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
    throw new TRPCError({ code: 'CONFLICT', message: RESULT_CHANGED_TEXT });
  }
  if (result.rowsWithheld || !tabularOf(result)) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: ROWS_NOT_SAVED_TEXT });
  }
  if (!input.acceptCut && sqlResultHasCut(result)) {
    throw new TRPCError({ code: 'PRECONDITION_FAILED', message: CUT_VALUES_TEXT });
  }
  return { tab, result };
}

/**
 * Write a table in its format. TSV is CSV with a tab between the fields, and starts with the same
 * byte order mark, so a spreadsheet reads it as UTF-8. A Redis console's table writes
 * here too, so the two engines have one writer.
 */
export async function writeTabular(
  result: TabularSource,
  format: SqlExportFormat,
  filePath: string
): Promise<void> {
  if (format === 'csv' || format === 'tsv') {
    const delimiter = format === 'csv' ? ',' : '\t';
    await writeFile(filePath, CSV_BOM + sqlResultDelimited(result, delimiter), 'utf8');
    return;
  }
  if (format === 'json') {
    await writeFile(filePath, sqlResultJson(result), 'utf8');
    return;
  }
  const columns = asTabular(result)?.columns ?? [];
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'monghoul';
  const sheet = workbook.addWorksheet('Query Results');
  sheet.addRow(columns.map((column) => column.name));
  sheet.getRow(1).font = { bold: true };
  for (const row of asTabular(result)?.rows ?? []) {
    const cells = columns.map((column) => excelCell(row[column.ordinal], column));
    const added = sheet.addRow(cells.map((cell) => cell.value));
    cells.forEach((cell, index) => {
      if (cell.numFmt) added.getCell(index + 1).numFmt = cell.numFmt;
    });
  }
  // `xlsx.writeFile` resolves on `finish`; the export waits for `close`, as MongoDB's does.
  const stream = createWriteStream(filePath);
  const closed = fileClosed(stream);
  workbook.xlsx.write(stream).then(
    () => stream.end(),
    (error: unknown) => stream.destroy(error as Error)
  );
  await closed;
}

/**
 * The export's log target, in its tab's engine: a ClickHouse export logs a ClickHouse
 * database, not a PostgreSQL one. A SQLite row names the profile only, with no
 * file path.
 */
function exportTarget(
  tab: { providerId: string; request: { database: string; schema: string | null } },
  profile: { id: string; name: string; configRevision: number }
) {
  if (tab.providerId === SQLITE_PROVIDER_ID) return sqliteActivityTarget(profile);
  return tab.providerId === CLICKHOUSE_PROVIDER_ID
    ? clickhouseTarget(profile, tab.request.database)
    : postgresqlTarget(profile, tab.request.database, tab.request.schema);
}

/**
 * Check the draft's result, then write it to the granted path and record it. A refused result
 * writes no file and no log row. A log row that cannot be written does not fail a written file.
 */
export async function exportSqlResult(
  deps: SqlResultExportDeps,
  input: SqlResultExportInput,
  redeemPath: () => string
): Promise<QueryExportResult> {
  const { tab, result } = await resultOf(deps, input);
  const filePath = redeemPath();
  const profile = await deps.profileOf(tab.connectionId).catch(() => undefined);
  const logs = deps.operationLogsModel.owner;
  const operationId = nanoid();
  const started = performance.now();
  let logBegun = false;
  try {
    logs.begin({
      operationId,
      state: 'running',
      providerId: tab.providerId,
      category: 'transfer',
      action: 'export',
      origin: 'user',
      source: 'tab',
      connectionId: tab.connectionId,
      target: exportTarget(tab, {
        id: tab.connectionId,
        name: profile?.name ?? '',
        configRevision: profile?.configRevision ?? 1
      })
    });
    logBegun = true;
  } catch (error) {
    logger.warn({ error: serializeError(error) }, 'Could not record a result export');
  }
  const end = async (fields: Omit<ActivityFinish, 'durationMs'>) => {
    if (!logBegun) return;
    await logs
      .finish(operationId, { ...fields, durationMs: performance.now() - started })
      .catch((error: unknown) => {
        logger.warn({ error: serializeError(error) }, 'Could not record a result export');
      });
  };
  const rowCount = tabularOf(result)?.rows.length ?? 0;
  try {
    await writeThroughPart(filePath, (part) => writeTabular(result, input.format, part));
    await end({
      state: 'success',
      counts: { returned: String(rowCount) },
      transfer: { format: input.format }
    });
    getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
      provider: tab.providerId,
      format: input.format,
      doc_count_bucket: docCountBucket(rowCount),
      duration_bucket: durationBucket(performance.now() - started)
    });
    return { success: true, documentCount: rowCount, filePath };
  } catch (error) {
    await end({
      state: 'error',
      error: {
        code: 'OPERATION_FAILED',
        message: error instanceof Error ? error.message : String(error)
      }
    });
    throw error;
  }
}
