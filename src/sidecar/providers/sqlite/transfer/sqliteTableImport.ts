/**
 * SQLite's writer of an Import into Table, the engine half of the import
 * route (`dataTransfer/import/sqlTableImportRouter.ts`), as PostgreSQL's and ClickHouse's.
 *
 * - `describe` reads the table's facts on a host (`tableFacts`): its type, its columns with their
 *   declared types, NOT NULL, defaults, key places and hidden state, and the facts hash, which is
 *   the fingerprint. A view is refused. A generated column and a virtual table's hidden column take
 *   no value. A rowid alias (`INTEGER PRIMARY KEY`) may stay out of the map. A table with no
 *   declared primary key, or a virtual table, has no upsert.
 * - `writeBatch` stores the batch's INSERT and rows and runs them through the coordinator as kind
 *   `table-import-batch` (`sqliteImportExecutor.ts`): one `importRows`, which checks the facts hash
 *   and writes every row in one transaction. Each value is text, so the column's affinity decides
 *   how SQLite stores it; a column with no type, or STRICT's ANY, takes a plain number as a number.
 *   It never throws.
 * - `generationFacts` reads what Generate Data needs beside `describe`
 *   (`sqliteGenerateFacts.ts`): the table's details from the catalog, then the parent samples and
 *   the maxima on one host.
 * - `afterImport` sends what a write changes once: the snapshots end and every window hears
 *   `providerData:changed`.
 */

import { createHash } from 'node:crypto';
import type { WriteStrategy } from '@shared/dataTransfer';
import type { BrowseLocator } from '@shared/providers/providerTab';
import { SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import { SQL_RESULT_PAYLOAD_BYTES } from '@shared/providers/sql/sqlLimits';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  cellText,
  IMPORT_TABLE_GONE_TEXT,
  IMPORT_TABLE_ONLY_TEXT,
  plainCell,
  type SqlImportCell,
  type SqlImportColumn
} from '@shared/providers/sql/sqlTableImport';
import { isSqliteBooleanType } from '@shared/providers/sqlite/sqliteDeclaredType';
import { sqliteBoundValue } from '@shared/providers/sqlite/sqliteParameters';
import { quoteSqliteName } from '@shared/providers/sqlite/sqliteQuote';
import type { SqliteImportBatchRequest } from '@shared/providers/sqlite/sqliteRequest';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type { QueryRunInput } from '../../run/queryRunTypes';
import type { SqlRunProfile } from '../../sql/run/sqlProviders';
import type {
  SqlImportBatch,
  SqlImportBatchOutcome,
  SqlImportDescribed,
  SqlTableWriter
} from '../../sql/transfer/sqlTableWriter';
import type { SqliteCatalog } from '../catalog/sqliteCatalogService';
import type { SqliteLease, SqliteTarget } from '../host/sqliteContexts';
import {
  REFERENCING_TABLES_SQL,
  sqliteClearReferencedText,
  tableHasRowsSql
} from '../host/sqliteHostEdits';
import type { SqliteQueryAnswer, SqliteTableFactsAnswer } from '../host/sqliteHostProtocol';
import type { SqliteRunProfile } from '../run/sqliteExecutor';
import { readSqliteGenerationFacts } from './sqliteGenerateFacts';
import type { SqliteImportBatches } from './sqliteImportExecutor';

/** A batch gets at least this long, also on a profile with a short query time limit. */
const BATCH_TIME_MS = 60_000;

/** A table with no declared primary key: ON CONFLICT has no key to name. */
export const SQLITE_NO_KEY_UPSERT_TEXT =
  'The table has no primary key, so SQLite cannot upsert into it. Use Insert.';
/** A virtual table: SQLite has no upsert on one. */
export const SQLITE_VIRTUAL_UPSERT_TEXT =
  'SQLite does not upsert into a virtual table. Use Insert.';
export const SQLITE_GENERATED_COLUMN_TEXT = 'A generated column takes no value.';
export const SQLITE_HIDDEN_COLUMN_TEXT = "A virtual table's hidden column takes no value.";

/** The writer's own facts of the table, which only it reads. */
export interface SqliteImportEngine {
  table: string;
  factsHash: string;
  /** The declared type of each column, by name. */
  types: Record<string, string>;
  primaryKey: string[];
}

export interface SqliteTableWriterDeps {
  lease(target: SqliteTarget, signal?: AbortSignal): Promise<SqliteLease>;
  /** The table's details: its key, unique indexes, foreign keys and DDL. */
  catalog: Pick<SqliteCatalog, 'describe'>;
  targetOf(connectionId: string): Promise<SqliteTarget>;
  batches: SqliteImportBatches;
  /** The coordinator's run of one batch. */
  run(
    input: QueryRunInput<SqliteImportBatchRequest, object, SqliteRunProfile>
  ): Promise<CoordinatedOutcome<SqlResult>>;
  /** What a committed SQLite write changes: the snapshots and the windows. */
  afterWrite(
    input: { profile: { id: string }; request: { database: string } },
    result: SqlResult
  ): void;
}

/** A column with no declared type, or STRICT's ANY: SQLite keeps a value's class as given. */
const keepsClass = (type: string) => type.trim() === '' || type.trim().toUpperCase() === 'ANY';

/** What `describe` reads beside the table's facts. */
export interface SqliteImportExtras {
  /** The other tables whose foreign keys name the table: Clear table is off. */
  referencedBy: string[];
  /**
   * The primary key has its own index (origin `pk`): an `INTEGER PRIMARY KEY DESC` or a WITHOUT
   * ROWID key, which is no rowid alias.
   */
  keyIndex: boolean;
}

const NO_EXTRAS: SqliteImportExtras = { referencedBy: [], keyIndex: false };

/** The import's columns and the writer's facts of a table's `tableFacts` answer. Pure. */
export function sqliteImportDescribed(
  name: string,
  facts: SqliteTableFactsAnswer,
  extras: SqliteImportExtras = NO_EXTRAS
): SqlImportDescribed {
  if (facts.type === null) throw new Error(IMPORT_TABLE_GONE_TEXT);
  if (facts.type !== 'table' && facts.type !== 'virtual') throw new Error(IMPORT_TABLE_ONLY_TEXT);
  const keyed = facts.columns.filter((column) => column.pk > 0).sort((a, b) => a.pk - b.pk);
  const primaryKey = keyed.map((column) => column.name);
  // `INTEGER PRIMARY KEY` of a rowid table is the rowid: SQLite gives a new row its number.
  const rowidAlias =
    !facts.withoutRowid &&
    !extras.keyIndex &&
    keyed.length === 1 &&
    keyed[0]?.type.toUpperCase() === 'INTEGER'
      ? keyed[0].name
      : null;
  const columns: SqlImportColumn[] = facts.columns.map((column) => ({
    name: column.name,
    type: column.type,
    nullable: !column.notNull,
    hasDefault: column.hasDefault || column.name === rowidAlias,
    inKey: column.pk > 0,
    refusal:
      column.hidden === 1
        ? SQLITE_HIDDEN_COLUMN_TEXT
        : column.hidden >= 2
          ? SQLITE_GENERATED_COLUMN_TEXT
          : null
  }));
  const upsertDisabled =
    facts.type === 'virtual'
      ? SQLITE_VIRTUAL_UPSERT_TEXT
      : primaryKey.length === 0
        ? SQLITE_NO_KEY_UPSERT_TEXT
        : undefined;
  const engine: SqliteImportEngine = {
    table: name,
    factsHash: facts.hash,
    types: Object.fromEntries(facts.columns.map((column) => [column.name, column.type])),
    primaryKey
  };
  return {
    table: {
      columns,
      primaryKey,
      fingerprint: facts.hash,
      ...(upsertDisabled === undefined ? {} : { upsertDisabled }),
      ...(extras.referencedBy.length > 0
        ? { clearDisabled: sqliteClearReferencedText(extras.referencedBy) }
        : {})
    },
    engine
  };
}

/** The table's quoted name in the main file. */
const tableOf = (engine: Pick<SqliteImportEngine, 'table'>) =>
  `main.${quoteSqliteName(engine.table)}`;

/** An upsert's ON CONFLICT: the mapped columns that are no key take the file's value. */
function conflictOf(
  engine: SqliteImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
) {
  if (strategy !== 'upsert') return '';
  const keys = engine.primaryKey.map(quoteSqliteName).join(', ');
  const set = columns.filter((column) => !engine.primaryKey.includes(column));
  // With only key columns mapped, the row's key sets itself, so an existing row still counts.
  const assigned = (set.length > 0 ? set : engine.primaryKey.slice(0, 1))
    .map((column) => `${quoteSqliteName(column)} = excluded.${quoteSqliteName(column)}`)
    .join(', ');
  return ` ON CONFLICT (${keys}) DO UPDATE SET ${assigned}`;
}

/** The INSERT of one row: a `?` for each mapped column. Pure. */
export function sqliteImportStatement(
  engine: SqliteImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  const names = columns.map(quoteSqliteName).join(', ');
  const places = columns.map(() => '?').join(', ');
  return `INSERT INTO ${tableOf(engine)} (${names}) VALUES (${places})${conflictOf(engine, columns, strategy)}`;
}

/** The statement the review plans: one row of NULLs, or the DELETE of Clear table. Pure. */
export function sqliteImportReviewStatement(
  engine: SqliteImportEngine,
  columns: readonly string[],
  strategy: WriteStrategy
): string {
  if (strategy === 'drop-insert') return `DELETE FROM ${tableOf(engine)}`;
  const names = columns.map(quoteSqliteName).join(', ');
  const nulls = columns.map(() => 'NULL').join(', ');
  return `INSERT INTO ${tableOf(engine)} (${names}) VALUES (${nulls})${conflictOf(engine, columns, strategy)}`;
}

/** The hex of a BLOB as an export writes it: `\x` and its hex, or JSON's bytes object. */
function bytesHexOf(cell: SqlImportCell): string | null {
  const plain = plainCell(cell);
  if (typeof plain === 'string') {
    return /^\\x(?:[0-9a-fA-F]{2})*$/.test(plain) ? plain.slice(2).toLowerCase() : null;
  }
  if (plain === null || !('json' in plain)) return null;
  try {
    const value = JSON.parse(plain.json) as { kind?: unknown; hex?: unknown };
    return value?.kind === 'bytes' &&
      typeof value.hex === 'string' &&
      /^(?:[0-9a-fA-F]{2})*$/.test(value.hex)
      ? value.hex.toLowerCase()
      : null;
  } catch {
    return null;
  }
}

/**
 * One file value as the host binds it. Pure. A BLOB column takes an exported BLOB as its bytes, so
 * an export and an import keep the bytes. A BOOL column takes true and false as 1
 * and 0, as Generate Data writes them.
 */
export function sqliteImportValue(
  type: string,
  cell: SqlImportCell
): string | number | null | { hex: string } {
  const upper = type.toUpperCase();
  // A BLOB column, and one with no type or STRICT's ANY, keeps bytes as bytes.
  if (upper.includes('BLOB') || keepsClass(type)) {
    const hex = bytesHexOf(cell);
    if (hex !== null) return { hex };
  }
  const text = cellText(plainCell(cell));
  if (text !== null && isSqliteBooleanType(type)) {
    const word = text.trim().toLowerCase();
    if (word === 'true' || word === 't') return 1;
    if (word === 'false' || word === 'f') return 0;
  }
  return text !== null && keepsClass(type) ? sqliteBoundValue(text) : text;
}

function batchOutcome(outcome: CoordinatedOutcome<SqlResult>, rows: number): SqlImportBatchOutcome {
  if (outcome.state === 'rejected') {
    return {
      status: 'failed',
      code: outcome.result.error?.code ?? 'REJECTED',
      message: outcome.message
    };
  }
  const { result } = outcome;
  if (outcome.status === 'unknown' || result.writeOutcome === 'unknown') {
    return {
      status: 'unknown',
      message: result.error?.message ?? 'No answer said whether the batch was saved.'
    };
  }
  if (outcome.status === 'success') {
    const affected = Number(result.affectedRows ?? rows);
    return { status: 'committed', rows: Number.isSafeInteger(affected) ? affected : rows };
  }
  if (outcome.status === 'cancelled') return { status: 'cancelled' };
  const error = result.error;
  return {
    status: 'failed',
    code: error?.serverCodeName ?? error?.code ?? 'QUERY_FAILED',
    message: error?.message ?? 'The batch failed.',
    ...(typeof error?.changeIndex === 'number' ? { rowIndex: error.changeIndex } : {})
  };
}

export function sqliteTableWriter(deps: SqliteTableWriterDeps): SqlTableWriter {
  return {
    providerId: SQLITE_PROVIDER_ID,

    async describe(connectionId, locator: BrowseLocator, signal): Promise<SqlImportDescribed> {
      if (locator.providerId !== 'sqlite') throw new Error(IMPORT_TABLE_ONLY_TEXT);
      if (locator.kind !== 'table') throw new Error(IMPORT_TABLE_ONLY_TEXT);
      const lease = await deps.lease(await deps.targetOf(connectionId), signal);
      let kill = false;
      try {
        const facts = await lease.host.request<SqliteTableFactsAnswer>({
          op: 'tableFacts',
          table: locator.name
        });
        const textsOf = async (sql: string) =>
          (
            await lease.host.request<SqliteQueryAnswer>({
              op: 'query',
              sql,
              params: [locator.name],
              cap: 1000
            })
          ).rows.map((row) => (row[0]?.kind === 'text' ? row[0].text : ''));
        const referencing = facts.type === null ? [] : await textsOf(REFERENCING_TABLES_SQL);
        // A child with no row changes with no clear.
        const referencedBy: string[] = [];
        for (const child of referencing) {
          const answer = await lease.host.request<SqliteQueryAnswer>({
            op: 'query',
            sql: tableHasRowsSql(child),
            params: [],
            cap: 1
          });
          const cell = answer.rows[0]?.[0];
          if (cell?.kind === 'integer' && cell.text === '1') referencedBy.push(child);
        }
        const keyIndex =
          facts.type === null
            ? false
            : (await textsOf("SELECT name FROM pragma_index_list(?1, 'main') WHERE origin = 'pk'"))
                .length > 0;
        return sqliteImportDescribed(locator.name, facts, { referencedBy, keyIndex });
      } catch (error) {
        kill = lease.signal.aborted;
        throw error;
      } finally {
        lease.release(kill);
      }
    },

    reviewStatement(_locator, described, columns, strategy) {
      return sqliteImportReviewStatement(described.engine as SqliteImportEngine, columns, strategy);
    },

    async writeBatch(batch: SqlImportBatch): Promise<SqlImportBatchOutcome> {
      const engine = batch.described.engine as SqliteImportEngine;
      const text = sqliteImportStatement(engine, batch.columns, batch.strategy);
      const types = batch.columns.map((column) => engine.types[column] ?? '');
      const rows = batch.rows.map((row) =>
        row.map((cell, at) => sqliteImportValue(types[at] ?? '', cell))
      );
      const digest = createHash('sha256')
        .update(text)
        .update('\u0000')
        .update(batch.clearFirst ? 'clear' : 'keep')
        .update('\u0000')
        .update(JSON.stringify(rows))
        .digest('hex');
      const batchId = batch.operationId;
      deps.batches.put(batchId, {
        table: engine.table,
        factsHash: engine.factsHash,
        clear: batch.clearFirst,
        text,
        rows
      });
      const profile = batch.profile as SqlRunProfile & SqliteRunProfile;
      try {
        const outcome = await deps.run({
          operationId: batch.operationId,
          profile,
          configRevision: profile.target.revision,
          request: {
            version: 1,
            providerId: SQLITE_PROVIDER_ID,
            kind: 'table-import-batch',
            database: 'main',
            batchId,
            digest
          },
          origin: 'user',
          owner: { kind: 'job', operationId: batch.importId },
          authorization: { kind: 'user' },
          policy: {},
          executionOptions: {
            resultLimit: 1,
            timeoutMs: Math.max(profile.target.config.queryTimeoutMs, BATCH_TIME_MS)
          },
          publication: 'mutation-receipt',
          activity: 'none',
          // A batch keeps no outcome and no identity once it settles; its receipt answers a repeat.
          ephemeral: true
        });
        return batchOutcome(outcome, rows.length);
      } catch (error) {
        return {
          status: 'failed',
          code:
            (error as { code?: unknown })?.code === undefined
              ? 'QUERY_FAILED'
              : String((error as { code: unknown }).code),
          message: error instanceof Error ? error.message : String(error)
        };
      } finally {
        deps.batches.delete(batchId);
      }
    },

    async generationFacts(connectionId, locator, options, signal) {
      if (locator.providerId !== 'sqlite' || locator.kind !== 'table') {
        throw new Error(IMPORT_TABLE_ONLY_TEXT);
      }
      const description = await deps.catalog
        .describe(
          connectionId,
          { version: 1, providerId: 'sqlite', kind: 'table', name: locator.name },
          signal
        )
        .catch((error: unknown) => {
          throw signal?.aborted ? error : new Error(IMPORT_TABLE_GONE_TEXT);
        });
      if (description.kind !== 'table') throw new Error(IMPORT_TABLE_ONLY_TEXT);
      const lease = await deps.lease(await deps.targetOf(connectionId), signal);
      try {
        return await readSqliteGenerationFacts(
          {
            query: (sql, cap) =>
              lease.host.request<SqliteQueryAnswer>({
                op: 'query',
                sql,
                params: [],
                cap,
                budgetBytes: SQL_RESULT_PAYLOAD_BYTES
              }),
            tableFacts: (table) =>
              lease.host.request<SqliteTableFactsAnswer>({ op: 'tableFacts', table })
          },
          description,
          options
        );
      } finally {
        lease.release(lease.signal.aborted);
      }
    },

    afterImport(profile, _locator, operationId) {
      // A data change: the snapshots end and every window reads the table's rows again.
      deps.afterWrite({ profile: { id: profile.id }, request: { database: 'main' } }, {
        operationId,
        statementClass: 'dml'
      } as SqlResult);
    }
  };
}
