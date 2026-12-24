/**
 * SQLite's entry in the SQL provider table: its request schema, its run
 * and the editor's analysis. A SQLite draft opens, saves and runs through the shared routes, as the
 * other SQL engines' do. `SqlRun.plan` has no connection, so the plan takes the keywords'
 * class (`sqliteKeywordClass`); the read asks the host for the real class on its own lease before
 * the query (`SqliteReadRun.checkRead`), so a statement the keywords take for a read and SQLite
 * classes as a write never runs. A write runs by the shared rules, with the review reasons
 * of `sqliteReviewReasons`. The request names the database `main`, SQLite's name of the main
 * file, and no schema.
 */

import type { DraftSourceLocator } from '@shared/providers/providerTab';
import { SQLITE_DISPLAY_NAME, SQLITE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  type SqlTreeActionId,
  SqlTreeActionRefusal,
  type SqlTreeActionTarget
} from '@shared/providers/sql/sqlTreeAction';
import type { SqliteObjectDescription } from '@shared/providers/sqlite/sqliteCatalog';
import { type SqliteLocator, sqliteLocatorKeyText } from '@shared/providers/sqlite/sqliteLocator';
import { sqliteBrowseSql } from '@shared/providers/sqlite/sqliteQuote';
import { sqliteActionStatement } from '@shared/providers/sqlite/sqliteTreeAction';
import { TRPCError } from '@trpc/server';
import type { CoordinatedOutcome } from '../../run/queryRunTypes';
import type {
  SqlProviderAdapter,
  SqlRun,
  SqlRunPlan,
  SqlScriptInput,
  SqlSourceOffsets
} from '../../sql/run/sqlProviders';
import { sqliteRequestSchema } from '../../sql/run/sqlRequestSchema';
import { sqliteLocatorSchema } from '../catalog/sqliteLocator';
import { analyzeSqliteSql, sqliteKeywordClass } from '../statements/sqliteAnalysis';
import { splitSqlite } from '../statements/sqliteStatements';
import type { SqliteRunInput, SqliteRunPolicy, SqliteRunProfile } from './sqliteExecutor';
import { sqliteAssistantRefusal } from './sqlitePathGuard';
import { sqliteColumnSources } from './sqliteResultSource';
import { planSqliteRun, type SqliteRunPlan, sqliteReasonsOf } from './sqliteRunPlan';
import { planSqliteScript } from './sqliteScriptPlan';

/** A script's options as SQLite reads them. */
type ScriptOptions = { parameters: SqlRequest['parameters']; writes: boolean };

/** The run profile and the coordinator's run of the runtime. */
export interface SqliteRunDeps {
  profile(connectionId: string): Promise<SqliteRunProfile>;
  run(input: SqliteRunInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** The coordinator's run of a script; absent: the engine runs no script. */
  runScript?(input: SqlScriptInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** The write receipt of an operation ID, for MCP's repeat of a write. */
  receiptOf?(operationId: string): { submittedDigest: string; requesterId?: string } | null;
}

/** The keywords' class of one statement's text; the plan passes the statement it picked. */
async function keywordClassOf(sql: string) {
  const split = splitSqlite(sql);
  const statement = split.ok ? split.statements[0] : undefined;
  return statement ? sqliteKeywordClass(statement) : 'read';
}

const sq = (plan: SqlRunPlan): SqliteRunPlan => plan as SqliteRunPlan;

function sqliteSqlRun(deps: SqliteRunDeps): SqlRun<SqliteRunPolicy, SqliteRunProfile> {
  // A build that runs no writes refuses one at the plan, as the editor's analysis does.
  const writes = (asked: boolean) => asked;
  return {
    plan: (source, offsets, options) =>
      planSqliteRun(
        source,
        offsets,
        {
          explain: options.explain,
          writes: writes(options.writes),
          parameters: options.parameters
        },
        keywordClassOf
      ),
    policyOf: (plan, logOrigin, requestRevision, reviewed = false) => {
      const { facts, prefixUtf16, sourceStartUtf16, sourceEndUtf16, explain } = sq(plan);
      return {
        statementClass: facts.statementClass,
        command: facts.command,
        logOrigin,
        destructive: facts.destructive,
        reviewed,
        ...(requestRevision === undefined ? {} : { requestRevision }),
        ...(explain ? { explain } : {}),
        // An Explain's result is the plan, not the statement's rows: it names no statement.
        ...(prefixUtf16 > 0 ? {} : { statement: { sourceStartUtf16, sourceEndUtf16 } })
      };
    },
    reasons: (plan) => sqliteReasonsOf(sq(plan)),
    profile: (connectionId) => deps.profile(connectionId),
    run: (input) => deps.run(input),
    // Scripts: every statement planned first, then each runs in its own host.
    ...(deps.runScript
      ? {
          planScript: (source: string, offsets: SqlSourceOffsets, options: ScriptOptions) =>
            planSqliteScript(
              source,
              offsets,
              { writes: writes(options.writes), parameters: options.parameters },
              keywordClassOf
            ),
          runScript: deps.runScript
        }
      : {}),
    ...(deps.receiptOf
      ? { receiptOf: (operationId: string) => deps.receiptOf?.(operationId) ?? null }
      : {})
  };
}

/** The catalog reads Browse uses: an object's description. */
export interface SqliteAdapterCatalog {
  describe(
    connectionId: string,
    locator: SqliteLocator,
    signal?: AbortSignal
  ): Promise<SqliteObjectDescription>;
}

/** The names that mean the rowid in a rowid table, unless a column has one of them. */
const ROWID_NAMES = new Set(['rowid', '_rowid_', 'oid']);

/**
 * Whether Browse of a table reads its rowid first: a rowid table with no primary key, and
 * no column named like the rowid, has no other key the grid can find a row by. A description that
 * fails reads no rowid; the result is then a read.
 */
async function browsesRowid(
  catalog: SqliteAdapterCatalog | undefined,
  connectionId: string,
  locator: SqliteLocator
): Promise<boolean> {
  if (!catalog || locator.kind !== 'table') return false;
  const described = await catalog.describe(connectionId, locator).catch(() => null);
  const facts = described?.tableFacts;
  if (facts?.tableType !== 'table' || facts.withoutRowid) return false;
  if (facts.primaryKey.length > 0) return false;
  return !described?.columns.some((column) => ROWID_NAMES.has(column.name.toLowerCase()));
}

/**
 * Browse's request of a table or a view: `SELECT * FROM "name" LIMIT 100` on `main`. A
 * table with no primary key reads `rowid, *`, which needs its description.
 */
function sqliteBrowse(catalog: SqliteAdapterCatalog | undefined) {
  return async (connectionId: string, locator: DraftSourceLocator): Promise<SqlRequest> => {
    if (locator.providerId !== SQLITE_PROVIDER_ID) {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'The locator is not SQLite' });
    }
    return {
      version: 1,
      providerId: SQLITE_PROVIDER_ID,
      kind: 'sql',
      database: 'main',
      schema: null,
      text: sqliteBrowseSql(locator, await browsesRowid(catalog, connectionId, locator)),
      parameters: []
    };
  };
}

/**
 * A tree action's statement and target from a SQLite locator: Drop, Clear All Rows and a
 * table's Rename, on `main` with no schema.
 */
export function sqliteActionTarget(
  action: SqlTreeActionId,
  locator: unknown,
  newName?: string
): SqlTreeActionTarget {
  const parsed = sqliteLocatorSchema.safeParse(locator);
  if (!parsed.success) throw new SqlTreeActionRefusal('The target is not a SQLite object.');
  const target = parsed.data;
  return {
    text: sqliteActionStatement(action, target, newName),
    database: 'main',
    schema: null,
    subject: `${action}:${sqliteLocatorKeyText(target)}`,
    kind: target.kind,
    shownName: target.name
  };
}

export function sqliteSqlAdapter(parts: {
  run?: SqliteRunDeps;
  catalog?: SqliteAdapterCatalog;
}): SqlProviderAdapter {
  const writes = parts.run !== undefined;
  return {
    providerId: SQLITE_PROVIDER_ID,
    displayName: SQLITE_DISPLAY_NAME,
    requestSchema: sqliteRequestSchema,
    browse: sqliteBrowse(parts.catalog),
    // The tree's Drop, Clear All Rows and Rename: pure, so present with no run.
    actions: { target: sqliteActionTarget },
    ...(parts.run ? { run: sqliteSqlRun(parts.run) } : {}),
    // An assistant never reads the file's path.
    assistantRefusal: sqliteAssistantRefusal,
    // A result's sources from the statement that ran, for the reference links.
    textSources: ({ text, columns }) => sqliteColumnSources(text, columns),
    // A build that runs no writes marks each write as refused.
    analysis: { analyze: async (input) => analyzeSqliteSql(input, writes) }
  };
}
