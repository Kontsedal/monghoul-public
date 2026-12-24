/**
 * The export of a SQL table or of a database's tables to files.
 *
 * The sidecar builds the statement from the table's locator (`selectAllStatement`) and the
 * engine's reader runs it to its end; each batch goes to the file before the next is read. One
 * export is one `export` operation with Stop, one log row and a toast. Each file is written through
 * its part file (`partFile.ts`), so a stop or a failure leaves the chosen name as it was. A database
 * export keeps the files it finished.
 */

import { join } from 'node:path';
import type { ActivityNativeTarget, SafeActivityTarget } from '@shared/activity';
import type { BrowseLocator } from '@shared/providers/providerTab';
import {
  EXCEL_MAX_DATA_ROWS,
  SQL_EXPORT_LIMIT_MS,
  SQL_EXPORT_MAX_TABLES
} from '@shared/providers/sql/sqlLimits';
import { selectAllStatement } from '@shared/providers/sql/sqlTableStatements';
import { sqliteActivityTarget } from '../../operations/activity/sqliteTarget';
import { transferFacts } from '../../operations/activity/transferFacts';
import type { OperationLogsModel } from '../../operations/operationLogsModel';
import type { OperationsModel } from '../../operations/operationsModel';
import { runOuterOperation } from '../../operations/outerOperation';
import { logger, serializeError } from '../../platform/logger';
import type { SqlProfileRef, SqlTableEngine } from '../../providers/sql/transfer/sqlTableEntry';
import {
  bytesCellsNotice,
  type SqlTableRead,
  type SqlTableReader
} from '../../providers/sql/transfer/sqlTableReader';
import { docCountBucket, durationBucket, getTelemetry, TelemetryEvents } from '../../telemetry';
import { fileNameOfCollection } from '../collectionFileNames';
import { writeThroughPart } from './partFile';
import { createSqlRowSink, type SqlFileFormat, type SqlFileOptions } from './sqlRowWriters';

/** The refusal of an Excel file with more rows than a sheet holds. */
export const EXCEL_ROWS_TEXT =
  'An Excel sheet holds at most 1,048,575 rows. Export to CSV or JSON, or set a row limit.';

/** The profile a log row and an operation name. */
export type SqlExportProfile = SqlProfileRef;

export interface SqlTableExportDeps {
  operationsModel: OperationsModel;
  operationLogsModel: Pick<OperationLogsModel, 'owner'>;
}

/** The name a title and a toast show: `schema.table` in PostgreSQL, `table` in ClickHouse. */
export function tableLabel(locator: BrowseLocator): string {
  return locator.providerId === 'postgresql' ? `${locator.schema}.${locator.name}` : locator.name;
}

/** The format's name in a title: CSV, JSON or Excel. */
const formatLabel = (format: SqlFileFormat) => (format === 'xlsx' ? 'Excel' : format.toUpperCase());

/**
 * The log row's target of an export or an import: the profile and the table's locator,
 * or the database's.
 */
export function sqlActivityTarget(
  profile: SqlExportProfile,
  locator: BrowseLocator | { providerId: SqlTableEngine; database: string }
): SafeActivityTarget {
  // A SQLite row names the profile only: the log keeps no file path.
  if (locator.providerId === 'sqlite') {
    return sqliteActivityTarget({
      id: profile.id,
      name: profile.name,
      configRevision: profile.configRevision
    });
  }
  let native: ActivityNativeTarget;
  if ('name' in locator) {
    native =
      locator.providerId === 'postgresql'
        ? { providerId: 'postgresql', locator }
        : { providerId: 'clickhouse', locator };
  } else {
    const { database } = locator;
    native =
      locator.providerId === 'postgresql'
        ? {
            providerId: 'postgresql',
            locator: { version: 1, providerId: 'postgresql', kind: 'database', database }
          }
        : {
            providerId: 'clickhouse',
            locator: { version: 1, providerId: 'clickhouse', kind: 'database', database }
          };
  }
  return {
    kind: 'saved',
    version: 1,
    profileId: profile.id,
    configRevision: profile.configRevision,
    label: profile.name,
    native
  };
}

/** The file's extension: `.gz` after a compressed text file. */
function exportExtension(format: SqlFileFormat, compress: boolean): string {
  const base = format === 'xlsx' ? 'xlsx' : format;
  return compress && format !== 'xlsx' ? `${base}.gz` : base;
}

/** One table's read into one file; the file is closed or torn down when it returns. */
export async function writeTable(
  reader: SqlTableReader,
  input: {
    connectionId: string;
    locator: BrowseLocator;
    filter?: string;
    limit?: number;
    format: SqlFileFormat;
    options: SqlFileOptions;
    filePath: string;
    queryId: string;
    deadlineAt: number;
    signal: AbortSignal;
    onRows(count: number): void;
  }
): Promise<SqlTableRead> {
  const sink = createSqlRowSink(input.format, input.filePath, input.options, input.signal);
  let begun = false;
  let count = 0;
  try {
    const read = await reader.read(
      {
        connectionId: input.connectionId,
        locator: input.locator,
        text: selectAllStatement(input.locator, {
          ...(input.filter === undefined ? {} : { filter: input.filter }),
          ...(input.limit === undefined ? {} : { limit: input.limit })
        }),
        queryId: input.queryId,
        deadlineAt: input.deadlineAt,
        signal: input.signal
      },
      {
        columns: async (columns) => {
          begun = true;
          await sink.begin(columns);
        },
        rows: async (rows) => {
          if (input.format === 'xlsx' && count + rows.length > EXCEL_MAX_DATA_ROWS) {
            throw new Error(EXCEL_ROWS_TEXT);
          }
          await sink.write(rows);
          count += rows.length;
          input.onRows(count);
        }
      }
    );
    if (!begun) await sink.begin([]);
    await sink.end();
    return read;
  } catch (error) {
    await sink.abort().catch(() => {});
    throw error;
  }
}

/**
 * The statement with `LIMIT 0`, before any file opens: a filter the server cannot parse, a
 * table that is gone or a refused read answers the request, and the window stays open.
 */
export async function checkTableRead(
  reader: SqlTableReader,
  input: { connectionId: string; locator: BrowseLocator; filter?: string; queryId: string },
  signal: AbortSignal
): Promise<void> {
  await reader.read(
    {
      connectionId: input.connectionId,
      locator: input.locator,
      text: selectAllStatement(input.locator, {
        ...(input.filter === undefined ? {} : { filter: input.filter }),
        limit: 0
      }),
      queryId: input.queryId,
      deadlineAt: Date.now() + 30_000,
      signal
    },
    { columns: async () => {}, rows: async () => {} }
  );
}

/** The progress of an export: a share of the limit, or none (a spinner) with no limit. */
function progressOf(count: number, limit: number | undefined): number | null {
  return limit === undefined ? null : Math.min(99, Math.floor((count * 100) / limit));
}

/** Starts one table's export and answers at once; the operation runs on. */
export function startTableExport(
  deps: SqlTableExportDeps,
  reader: SqlTableReader,
  input: {
    profile: SqlExportProfile;
    locator: BrowseLocator;
    operationId: string;
    filePath: string;
    format: SqlFileFormat;
    options: SqlFileOptions;
    filter?: string;
    limit?: number;
  }
): void {
  const { operationsModel } = deps;
  const { profile, locator, operationId, filePath, format, limit } = input;
  const name = tableLabel(locator);
  const label = formatLabel(format);
  const facts = transferFacts({ format, path: filePath });
  let rows = 0;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'export',
      title: `Export ${name} to ${label}`,
      connectionId: profile.id,
      configRevision: profile.configRevision,
      progressDescription: 'Starting export…',
      determinate: limit !== undefined,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: { message: `Exported ${name} to ${label}`, level: 'success' }
        }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: locator.providerId,
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'sidebar',
          connectionId: profile.id,
          target: sqlActivityTarget(profile, locator)
        },
        finish: ({ status }) =>
          status === 'completed'
            ? { counts: { returned: String(rows) }, transfer: facts }
            : status === 'cancelled'
              ? { transfer: facts }
              : {}
      },
      log: ({ status, durationMs, error }) => {
        if (status === 'completed') {
          getTelemetry().track(TelemetryEvents.EXPORT_COMPLETED, {
            provider: locator.providerId,
            format,
            doc_count_bucket: docCountBucket(rows),
            duration_bucket: durationBucket(durationMs)
          });
          return;
        }
        if (status === 'failed') {
          logger.error({ operationId, error: serializeError(error) }, 'SQL table export failed');
        }
      }
    },
    async (context) => {
      const read = await writeThroughPart(
        filePath,
        (part) =>
          writeTable(reader, {
            connectionId: profile.id,
            locator,
            ...(input.filter === undefined ? {} : { filter: input.filter }),
            ...(limit === undefined ? {} : { limit }),
            format,
            options: input.options,
            filePath: part,
            queryId: operationId,
            deadlineAt: Date.now() + SQL_EXPORT_LIMIT_MS,
            signal: context.signal,
            onRows: (count) => {
              rows = count;
              operationsModel.updateProgress(
                operationId,
                progressOf(count, limit),
                `Exported ${count.toLocaleString('en-US')} rows`
              );
            }
          }),
        context.signal
      );
      // The bytes notice is the export's, not the reader's: an analysis writes no file.
      const said = [
        ...read.notices,
        ...(read.bytesCells ? [bytesCellsNotice(read.bytesCells)] : [])
      ];
      if (said.length > 0) {
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message: `Exported ${name} to ${label}. ${said.join(' ')}`,
              level: 'info'
            }
          }
        ]);
      }
      return read;
    }
  ).catch(() => {});
}

/** A table of a database export, by its schema (null in ClickHouse) and name. */
export interface SqlTableChoice {
  schema: string | null;
  name: string;
}

const choiceKey = (schema: string | null, name: string) => `${schema ?? ''}\u0000${name}`;

/**
 * The tables a database export writes: the chosen ones that the database still has, or with
 * no choice every table, and the views and materialized views when the user asked for them.
 */
export function tablesToExport(
  listed: readonly { locator: BrowseLocator }[],
  choice: { tables?: readonly SqlTableChoice[]; includeViews?: boolean }
): BrowseLocator[] {
  const locators = listed.map((table) => table.locator);
  if (choice.tables) {
    const chosen = new Set(choice.tables.map((table) => choiceKey(table.schema, table.name)));
    return locators.filter((locator) =>
      chosen.has(
        choiceKey(locator.providerId === 'postgresql' ? locator.schema : null, locator.name)
      )
    );
  }
  return locators.filter((locator) => locator.kind === 'table' || choice.includeViews === true);
}

/** Starts a database export and answers at once; one table after the other, in name order. */
export function startDatabaseExport(
  deps: SqlTableExportDeps,
  reader: SqlTableReader,
  input: {
    profile: SqlExportProfile;
    providerId: SqlTableEngine;
    database: string;
    operationId: string;
    dirPath: string;
    format: SqlFileFormat;
    options: SqlFileOptions;
    tables?: readonly SqlTableChoice[];
    includeViews?: boolean;
  }
): void {
  const { operationsModel } = deps;
  const { profile, database, operationId, dirPath, format } = input;
  const label = formatLabel(format);
  // A SQLite file has one database, `main`: its export names the profile.
  const shown = input.providerId === 'sqlite' ? profile.name : `database ${database}`;
  let tablesDone = 0;
  void runOuterOperation(
    operationsModel,
    {
      id: operationId,
      kind: 'export',
      title: `Export ${shown}`,
      connectionId: profile.id,
      configRevision: profile.configRevision,
      progressDescription: 'Starting database export…',
      determinate: true,
      quiet: false,
      onSuccess: [
        {
          type: 'toast:show',
          payload: { message: `Exported ${shown} to ${label} files`, level: 'success' }
        }
      ],
      owner: { kind: 'user' },
      activity: {
        logs: deps.operationLogsModel.owner,
        begin: {
          providerId: input.providerId,
          category: 'transfer',
          action: 'export',
          origin: 'user',
          source: 'sidebar',
          connectionId: profile.id,
          target: sqlActivityTarget(profile, { providerId: input.providerId, database })
        },
        // The row names the folder, never the path to it.
        finish: ({ status }) =>
          status === 'failed'
            ? {}
            : { transfer: transferFacts({ format, path: dirPath, collections: tablesDone }) }
      },
      log: ({ status, error }) => {
        if (status === 'failed') {
          logger.error({ operationId, error: serializeError(error) }, 'SQL database export failed');
        }
      }
    },
    async (context) => {
      const listed = await reader.listTables(
        profile.id,
        database,
        SQL_EXPORT_MAX_TABLES,
        context.signal
      );
      const tables = tablesToExport(listed, input);
      if (tables.length === 0) throw new Error('The database has no table to export.');
      const taken = new Set<string>();
      const extension = exportExtension(format, input.options.compress ?? false);
      const deadlineAt = Date.now() + SQL_EXPORT_LIMIT_MS;
      const notices = new Set<string>();
      // One total over the tables, not one notice a count.
      let bytesCells = 0;
      for (const [index, locator] of tables.entries()) {
        const name = tableLabel(locator);
        const filePath = join(dirPath, `${fileNameOfCollection(name, taken)}.${extension}`);
        const share = Math.floor((index * 100) / tables.length);
        const step = `Exporting ${name} (${index + 1} of ${tables.length})`;
        operationsModel.updateProgress(operationId, share, step);
        try {
          const read = await writeThroughPart(
            filePath,
            (part) =>
              writeTable(reader, {
                connectionId: profile.id,
                locator,
                format,
                options: input.options,
                filePath: part,
                queryId: `${operationId}-${index}`,
                deadlineAt,
                signal: context.signal,
                onRows: (count) =>
                  operationsModel.updateProgress(
                    operationId,
                    share,
                    `${step}: ${count.toLocaleString('en-US')} rows`
                  )
              }),
            context.signal
          );
          for (const notice of read.notices) notices.add(notice);
          bytesCells += read.bytesCells ?? 0;
        } catch (error) {
          if (context.signal.aborted) throw error;
          const message = error instanceof Error ? error.message : String(error);
          throw new Error(`${name}: ${message}`, { cause: error });
        }
        tablesDone += 1;
      }
      if (bytesCells > 0) notices.add(bytesCellsNotice(bytesCells));
      if (notices.size > 0) {
        operationsModel.setOnSuccess(operationId, [
          {
            type: 'toast:show',
            payload: {
              message: `Exported ${shown} to ${label} files. ${[...notices].join(' ')}`,
              level: 'info'
            }
          }
        ]);
      }
      return { tables: tablesDone };
    }
  ).catch(() => {});
}
