/**
 * SQLite's table reader for an export, as ClickHouse's
 * (`clickhouseTableExport.ts`). The read leases a host process of the profile and opens a cursor
 * on the statement; the reader asks for the rows in batches, and the caller writes each batch
 * before the next is read. Each value is whole: a TEXT is its exact text, a BLOB its bytes, an
 * INTEGER or a REAL the text the host gives. Stop and the deadline kill the host, because
 * `bun:sqlite` has no interrupt and a killed process stops its statement at once.
 */
import type { BrowseLocator } from '@shared/providers/providerTab';
import { SQL_EXPORT_BATCH_ROWS } from '@shared/providers/sql/sqlLimits';
import type { SamplePlan } from '@shared/providers/sql/sqlTableStatements';
import { FILTER_SHAPE_TEXT, selectAllStatement } from '@shared/providers/sql/sqlTableStatements';
import {
  type SqliteBoundValue,
  sqliteBindingOf,
  sqliteParametersOf
} from '@shared/providers/sqlite/sqliteParameters';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import {
  ReadTimeLimitError,
  readSignal,
  rowBytes,
  SampleTargetMissingError,
  type SqlExportTable,
  type SqlExportValue,
  type SqlTableBatchSink,
  type SqlTableRead,
  type SqlTableReader,
  type SqlTableReadRequest
} from '../../sql/transfer/sqlTableReader';
import type { SqliteCatalog } from '../catalog/sqliteCatalogService';
import type { SqliteLease, SqliteTarget } from '../host/sqliteContexts';
import type {
  SqliteCursorAnswer,
  SqliteQueryAnswer,
  SqliteRowsAnswer
} from '../host/sqliteHostProtocol';
import type { SqliteCell } from '../host/sqliteValues';
import { PRAGMA_TEXT } from '../run/sqliteReads';
import { sqliteColumnsOf } from '../run/sqliteResult';
import { splitSqlite } from '../statements/sqliteStatements';

/** The values of one `nextRows` answer at most: the row that passes them ends the batch. */
const SQLITE_EXPORT_BATCH_BYTES = 4 * 1024 * 1024;

/**
 * The notice of text values that hold U+FFFD: `bun:sqlite` reads a TEXT that is not
 * UTF-8 with U+FFFD in place of its bad bytes, so the file can differ from the database there. A
 * valid text that holds U+FFFD counts too, so the count is an upper bound.
 */
const replacementNotice = (count: number) =>
  `${count.toLocaleString('en-US')} text ${count === 1 ? 'value holds' : 'values hold'} U+FFFD (\uFFFD). SQLite text that is not UTF-8 reads that way, so these values may differ from the bytes in the database file.`;

/** The refusal of a filter with a placeholder: an export binds no values. */
export const SQLITE_FILTER_PARAMETER_TEXT =
  'The WHERE condition binds no values: write the value in the condition, not a placeholder.';

export interface SqliteTableReaderDeps {
  lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease>;
  targetOf(connectionId: string): Promise<SqliteTarget>;
  catalog: Pick<SqliteCatalog, 'listObjects'>;
}

/** An export value of a host cell: the cursor sends whole values, so no cell is cut. */
function sqliteExportValue(cell: SqliteCell): SqlExportValue {
  switch (cell.kind) {
    case 'null':
      return null;
    case 'blob':
      return { kind: 'bytes', hex: cell.hex, originalBytes: cell.bytes };
    default:
      return cell.text;
  }
}

/**
 * Why a filter is not one condition as SQLite reads it, or null: after the shared check, the
 * whole statement must split into one statement, and the filter may hold no placeholder.
 */
function sqliteFilterProblem(locator: BrowseLocator, filter: string): string | null {
  const text = selectAllStatement(locator, { filter });
  const split = splitSqlite(text);
  if (!split.ok || split.statements.length !== 1) return FILTER_SHAPE_TEXT;
  if (sqliteParametersOf(filter).length > 0) return SQLITE_FILTER_PARAMETER_TEXT;
  return null;
}

/** The values a read binds: a draft's parameters, or none for a table. */
function paramsOf(
  request: SqlTableReadRequest
): SqliteBoundValue[] | Record<string, SqliteBoundValue> {
  if (!request.query) return [];
  const binding = sqliteBindingOf(sqliteParametersOf(request.text), request.query.parameters);
  if (!binding.ok) throw new Error(binding.message);
  return binding.params;
}

export function sqliteTableReader(deps: SqliteTableReaderDeps): SqlTableReader {
  async function read(
    request: SqlTableReadRequest,
    sink: SqlTableBatchSink
  ): Promise<SqlTableRead> {
    const { signal, timedOut, dispose } = readSignal(request.signal, request.deadlineAt);
    let lease: SqliteLease;
    try {
      lease = await deps.lease(await deps.targetOf(request.connectionId), signal);
    } catch (error) {
      dispose();
      throw timedOut() ? new ReadTimeLimitError() : error;
    }
    // Stop, the deadline, an edit, a delete or the shutdown kill the host: its statement ends.
    const onStop = () => lease.release(true);
    let killed = false;
    let open = false;
    try {
      lease.signal.throwIfAborted();
      lease.signal.addEventListener('abort', onStop, { once: true });
      const params = paramsOf(request);
      const cursor = await lease.host.request<SqliteCursorAnswer>({
        op: 'openCursor',
        sql: request.text,
        params
      });
      open = true;
      await sink.columns(sqliteColumnsOf(cursor.columns));
      let rowCount = 0;
      let bytes = 0;
      let bytesCells = 0;
      let stoppedAtBytes = false;
      let replaced = 0;
      for (;;) {
        const answer = await lease.host.request<SqliteRowsAnswer>({
          op: 'nextRows',
          count: SQL_EXPORT_BATCH_ROWS,
          budgetBytes: SQLITE_EXPORT_BATCH_BYTES
        });
        if (answer.done) open = false;
        const batch: SqlExportValue[][] = [];
        for (const cells of answer.rows) {
          const row = cells.map(sqliteExportValue);
          // A byte budget stops before the row that passes it, as ClickHouse's read.
          if (request.maxBytes !== undefined) {
            const size = rowBytes(row);
            if (bytes + size > request.maxBytes) {
              stoppedAtBytes = true;
              break;
            }
            bytes += size;
          }
          bytesCells += cells.filter((cell) => cell.kind === 'blob').length;
          replaced += cells.filter(
            (cell) => cell.kind === 'text' && cell.text.includes('\uFFFD')
          ).length;
          batch.push(row);
        }
        if (batch.length > 0) {
          await sink.rows(batch);
          rowCount += batch.length;
        }
        if (answer.done || stoppedAtBytes) break;
        lease.signal.throwIfAborted();
      }
      if (!stoppedAtBytes) lease.signal.throwIfAborted();
      return {
        rowCount,
        notices: replaced > 0 ? [replacementNotice(replaced)] : [],
        ...(bytesCells > 0 ? { bytesCells } : {}),
        ...(stoppedAtBytes ? { stoppedAtBytes: true as const } : {})
      };
    } catch (error) {
      if (lease.signal.aborted) {
        killed = true;
        if (timedOut()) throw new ReadTimeLimitError();
        throw request.signal.reason ?? lease.signal.reason ?? error;
      }
      throw error;
    } finally {
      dispose();
      lease.signal.removeEventListener('abort', onStop);
      // A cursor that did not reach its end is closed, so the host holds no read transaction; a
      // host that cannot close it is not used again.
      if (open && !killed) {
        await lease.host.request({ op: 'closeCursor' }).catch(() => {
          killed = true;
        });
      }
      // A host that ran a PRAGMA ends, so no setting of its connection reaches the next read.
      lease.release(killed || PRAGMA_TEXT.test(request.text));
    }
  }

  async function listTables(
    connectionId: string,
    _database: string,
    limit: number,
    signal?: AbortSignal
  ): Promise<SqlExportTable[]> {
    const objects = await deps.catalog.listObjects(connectionId, signal);
    return objects
      .filter((object) => object.kind === 'table' || object.kind === 'view')
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .slice(0, limit)
      .map((object) => ({
        locator: {
          version: 1 as const,
          providerId: 'sqlite' as const,
          kind: object.kind as 'table' | 'view',
          name: object.name
        }
      }));
  }

  /**
   * How a Schema Analysis samples: a table that holds more rows than the sample is read in
   * a random order, else every row is read; its count is the estimate. A view is read from its
   * first rows with no count, because a count runs the view's whole query.
   */
  async function samplePlan(
    connectionId: string,
    locator: BrowseLocator,
    rows: number,
    signal?: AbortSignal
  ): Promise<{ plan: SamplePlan; estimate: number | null }> {
    if (locator.providerId !== 'sqlite' || locator.kind !== 'table') {
      return { plan: { method: 'first-rows' }, estimate: null };
    }
    const lease = await deps.lease(await deps.targetOf(connectionId), signal);
    const onStop = () => lease.release(true);
    lease.signal.addEventListener('abort', onStop, { once: true });
    try {
      const answer = await lease.host.request<SqliteQueryAnswer>({
        op: 'query',
        sql: `SELECT count(*) FROM main.${quoteSqliteName(locator.name)}`,
        params: [],
        cap: 1
      });
      const cell = answer.rows[0]?.[0];
      const count = cell?.kind === 'integer' ? Number(cell.text) : null;
      const estimate = count !== null && Number.isSafeInteger(count) ? count : null;
      return {
        plan:
          estimate !== null && estimate > rows ? { method: 'random' } : { method: 'first-rows' },
        estimate
      };
    } catch (error) {
      if (lease.signal.aborted) throw signal?.reason ?? error;
      // A table that is gone: the read after says so with SQLite's own text.
      if (error instanceof Error && /no such table/i.test(error.message)) {
        throw new SampleTargetMissingError(locator.name);
      }
      throw error;
    } finally {
      lease.signal.removeEventListener('abort', onStop);
      lease.release();
    }
  }

  return {
    providerId: 'sqlite',
    filterProblem: async (locator, filter) => sqliteFilterProblem(locator, filter),
    read,
    listTables,
    samplePlan
  };
}
