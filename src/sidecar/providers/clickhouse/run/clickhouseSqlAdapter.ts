/**
 * ClickHouse's entry in the SQL provider table: its request schema, its
 * run, the editor's analysis and Browse's request. A ClickHouse draft
 * opens, saves and runs through the shared routes, as a PostgreSQL one does.
 */

import type { ClickhouseObjectDescription } from '@shared/providers/clickhouse/clickhouseCatalog';
import {
  CLICKHOUSE_ANALYZE_UNKNOWN_TEXT,
  CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT
} from '@shared/providers/clickhouse/clickhouseExplain';
import { CH_CLIENT_DEADLINE_EXTRA_MS } from '@shared/providers/clickhouse/clickhouseLimits';
import type {
  ClickhouseLocator,
  ClickhouseObjectKind
} from '@shared/providers/clickhouse/clickhouseLocator';
import { clickhouseLocatorKeyText } from '@shared/providers/clickhouse/clickhouseLocator';
import type {
  ClickhouseExplainAnalyzeSupport,
  ClickhouseQueryLogProfileState
} from '@shared/providers/clickhouse/clickhouseQueryLog';
import { clickhouseBrowseSql } from '@shared/providers/clickhouse/clickhouseQuote';
import { CLICKHOUSE_REVIEW_REASON_LABELS } from '@shared/providers/clickhouse/clickhouseReviewReasons';
import {
  clickhouseActionStatement,
  databaseNotEmptyText,
  defaultDatabaseText
} from '@shared/providers/clickhouse/clickhouseTreeAction';
import { CLICKHOUSE_DISPLAY_NAME, CLICKHOUSE_PROVIDER_ID } from '@shared/providers/providerTypes';
import type { SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import {
  type SqlTreeActionId,
  SqlTreeActionRefusal,
  type SqlTreeActionTarget
} from '@shared/providers/sql/sqlTreeAction';
import { TRPCError } from '@trpc/server';
import type { CoordinatedOutcome } from '../../run/queryRunTypes';
import { createBackgroundDescribe } from '../../sql/catalog/backgroundDescribe';
import type { StoredBrowse } from '../../sql/catalog/sqlDescriptionStore';
import type {
  SqlProviderAdapter,
  SqlRun,
  SqlRunPlan,
  SqlSourceOffsets
} from '../../sql/run/sqlProviders';
import { clickhouseRequestSchema } from '../../sql/run/sqlRequestSchema';
import type { SqlScriptInput } from '../../sql/run/sqlScriptRunner';
import { clickhouseLocatorSchema } from '../catalog/clickhouseLocator';
import type { ClickhouseReadonly } from '../client/clickhouseContexts';
import { clickhouseNamedTargets, clickhouseServerWideRead } from '../statements/clickhouseScope';
import {
  analyzeClickhouseSql,
  type ClickhouseRunPlan,
  planClickhouseRun
} from '../statements/clickhouseStatements';
import { SERVER_USER_READONLY_TEXT } from '../writes/clickhouseWrites';
import type {
  ClickhouseRunInput,
  ClickhouseRunPolicy,
  ClickhouseRunProfile
} from './clickhouseExecutor';
import { clickhouseColumnSources } from './clickhouseResultSource';
import { planClickhouseScript } from './clickhouseScriptPlan';

type ObjectLocator = Extract<ClickhouseLocator, { kind: ClickhouseObjectKind }>;

/** The ClickHouse catalog a Browse reads. */
export interface ClickhouseAdapterCatalog {
  describe(
    connectionId: string,
    locator: ObjectLocator,
    signal?: AbortSignal
  ): Promise<ClickhouseObjectDescription>;
  /** A database's object count and whether it is the profile's own. */
  databaseFacts?(
    connectionId: string,
    database: string
  ): Promise<{ objects: number; isDefault: boolean }>;
  /** The server user's own `readonly` (`ClickhouseCatalog.userReadonly`). */
  userReadonly?(connectionId: string): Promise<ClickhouseReadonly>;
  /** The Browse part the last describe stored, read with no server. */
  storedBrowse?(
    connectionId: string,
    locator: ObjectLocator
  ): Promise<StoredBrowse<ClickhouseObjectDescription['browse']> | null>;
}

/** The run profile and the coordinator's run of the runtime. */
export interface ClickhouseRunDeps {
  profile(connectionId: string): Promise<ClickhouseRunProfile>;
  run(input: ClickhouseRunInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** The write receipt of an operation ID, for MCP's repeat of a write. */
  receiptOf?(operationId: string): { submittedDigest: string; requesterId?: string } | null;
  /** The coordinator's run of a script; absent: the engine runs no script. */
  runScript?(input: SqlScriptInput): Promise<CoordinatedOutcome<SqlResult>>;
  /**
   * A finished run's profile from `system.query_log` (`ClickhouseRunInsights`). Absent: the
   * adapter has no `runProfile`.
   */
  queryLogProfile?(
    input: { connectionId: string; queryId: string; executedAt?: string },
    signal?: AbortSignal
  ): Promise<ClickhouseQueryLogProfileState>;
  /**
   * Whether the server has `EXPLAIN ANALYZE` (`ClickhouseRunInsights`): one probe
   * per profile and revision. Absent: Analyze is refused.
   */
  explainAnalyzeSupport?(
    connectionId: string,
    signal?: AbortSignal
  ): Promise<ClickhouseExplainAnalyzeSupport>;
}

/** The probe's answer, `unknown` for a probe that failed (a profile that is gone too). */
async function analyzeSupportOf(
  deps: ClickhouseRunDeps,
  connectionId: string,
  signal?: AbortSignal
): Promise<ClickhouseExplainAnalyzeSupport> {
  if (!deps.explainAnalyzeSupport) return 'unsupported';
  try {
    return await deps.explainAnalyzeSupport(connectionId, signal);
  } catch {
    signal?.throwIfAborted();
    // A gone profile and a password to type end in the run's own refusal after this one.
    return 'unknown';
  }
}

/** A plan the ClickHouse adapter made: its statement's class is there. */
const ch = (plan: SqlRunPlan): ClickhouseRunPlan => plan as ClickhouseRunPlan;

/**
 * ClickHouse's run of a statement. The plan refuses what does not run before any request.
 * The client deadline is the profile's time limit plus `CH_CLIENT_DEADLINE_EXTRA_MS`, so
 * the server's own limit (`max_execution_time`) ends a slow read first, with its own error.
 */
export function clickhouseSqlRun(
  deps: ClickhouseRunDeps
): SqlRun<ClickhouseRunPolicy, ClickhouseRunProfile> {
  return {
    plan: async (source, offsets, options) => planClickhouseRun(source, offsets, options),
    policyOf: (plan, logOrigin, requestRevision, reviewed = false) => {
      const { classification, facts, prefixUtf16, text, sourceStartUtf16, sourceEndUtf16 } =
        ch(plan);
      const { explain } = plan;
      // Only a Plan reads `EXPLAIN ESTIMATE` too: the other kinds answer text.
      const plain = explain === undefined || explain.options[0] === 'PLAN';
      return {
        statementClass: classification.statementClass,
        command: facts.command,
        logOrigin,
        destructive: classification.requiresDestructiveReview,
        ...(classification.inParts ? { inParts: true } : {}),
        reviewed,
        ...(requestRevision === undefined ? {} : { requestRevision }),
        // An Explain also reads the estimate of its statement. Its result is the plan,
        // not the statement's rows, so it names no statement for the lookups.
        ...(prefixUtf16 > 0
          ? plain
            ? { estimate: text.slice(prefixUtf16) }
            : {}
          : { statement: { sourceStartUtf16, sourceEndUtf16 } }),
        ...(explain ? { explain } : {})
      };
    },
    // Analyze runs only where the probe answered `supported`.
    explainRefusal: async (connectionId, plan, signal) => {
      if (plan.explain?.mode !== 'analyze') return null;
      const support = await analyzeSupportOf(deps, connectionId, signal);
      if (support === 'supported') return null;
      return support === 'unsupported'
        ? CLICKHOUSE_ANALYZE_UNSUPPORTED_TEXT
        : CLICKHOUSE_ANALYZE_UNKNOWN_TEXT;
    },
    // Why a planned write needs the user's review; none for a read.
    reasons: (plan) =>
      (ch(plan).classification.reviewReasons ?? []).map((code) => ({
        code,
        label: CLICKHOUSE_REVIEW_REASON_LABELS[code]
      })),
    profile: (connectionId) => deps.profile(connectionId),
    run: (input) =>
      deps.run({
        ...input,
        executionOptions: {
          ...input.executionOptions,
          timeoutMs: input.executionOptions.timeoutMs + CH_CLIENT_DEADLINE_EXTRA_MS
        }
      }),
    // Scripts: every statement planned first, then run one request each.
    ...(deps.runScript
      ? {
          planScript: async (
            source: string,
            offsets: SqlSourceOffsets,
            options: { parameters: SqlRequest['parameters']; writes: boolean }
          ) => planClickhouseScript(source, offsets, options),
          runScript: deps.runScript
        }
      : {}),
    ...(deps.receiptOf
      ? { receiptOf: (operationId: string) => deps.receiptOf?.(operationId) ?? null }
      : {})
  };
}

/**
 * A tree action's statement and target from a ClickHouse locator: Drop, Clear All Rows and
 * Rename. The locator has no schema level, so the request names none.
 */
export function clickhouseActionTarget(
  action: SqlTreeActionId,
  locator: unknown,
  newName?: string
): SqlTreeActionTarget {
  const parsed = clickhouseLocatorSchema.safeParse(locator);
  if (!parsed.success) throw new SqlTreeActionRefusal('The target is not a ClickHouse object.');
  const target = parsed.data;
  const text = clickhouseActionStatement(action, target, newName);
  return {
    text,
    database: target.database,
    schema: null,
    subject: `${action}:${clickhouseLocatorKeyText(target)}`,
    kind: target.kind,
    shownName: 'name' in target ? `${target.database}.${target.name}` : target.database
  };
}

/**
 * A database's Drop and Rename check: the connection's own database is refused
 * for both, and a database that holds an object for Drop. Another locator needs no check.
 */
export async function clickhouseDatabasePrecheck(
  facts: NonNullable<ClickhouseAdapterCatalog['databaseFacts']>,
  connectionId: string,
  action: SqlTreeActionId,
  locator: unknown
): Promise<void> {
  const parsed = clickhouseLocatorSchema.safeParse(locator);
  if (!parsed.success || parsed.data.kind !== 'database') return;
  const { database } = parsed.data;
  const { objects, isDefault } = await facts(connectionId, database);
  if (isDefault) throw new SqlTreeActionRefusal(defaultDatabaseText(database));
  if (action === 'drop' && objects > 0) {
    throw new SqlTreeActionRefusal(databaseNotEmptyText(database, objects));
  }
}

/**
 * A tree action's server check, at prepare and again at execute: a server user with `readonly` 1
 * or 2 cannot write, so the action is refused before the confirm. Then the database check
 * (`clickhouseDatabasePrecheck`) runs. The write executor refuses the same user at the send.
 */
async function clickhouseActionPrecheck(
  catalog: Pick<ClickhouseAdapterCatalog, 'databaseFacts' | 'userReadonly'>,
  connectionId: string,
  action: SqlTreeActionId,
  locator: unknown
): Promise<void> {
  if (catalog.userReadonly && (await catalog.userReadonly(connectionId)) !== 0) {
    throw new SqlTreeActionRefusal(SERVER_USER_READONLY_TEXT);
  }
  if (catalog.databaseFacts) {
    await clickhouseDatabasePrecheck(catalog.databaseFacts, connectionId, action, locator);
  }
}

export function clickhouseSqlAdapter(parts: {
  catalog?: ClickhouseAdapterCatalog;
  run?: ClickhouseRunDeps;
}): SqlProviderAdapter {
  const { catalog } = parts;
  const queryLogProfile = parts.run?.queryLogProfile;
  const describeInBackground = createBackgroundDescribe();
  return {
    providerId: CLICKHOUSE_PROVIDER_ID,
    displayName: CLICKHOUSE_DISPLAY_NAME,
    requestSchema: clickhouseRequestSchema,
    ...(parts.run ? { run: clickhouseSqlRun(parts.run) } : {}),
    // A write is allowed in the editor where the build runs writes.
    analysis: {
      analyze: async (input) => analyzeClickhouseSql(input, parts.run !== undefined)
    },
    // The databases a statement names, for MCP's database allowlist.
    namedTargets: clickhouseNamedTargets,
    serverWideRead: clickhouseServerWideRead,
    // The tree's Drop, Clear All Rows and Rename: pure, so present with no run.
    actions: {
      target: clickhouseActionTarget,
      // The catalog is a class: its methods are called on it, never passed alone.
      ...(catalog?.databaseFacts || catalog?.userReadonly
        ? {
            precheck: (connectionId, action, locator) => {
              const { databaseFacts, userReadonly } = catalog;
              return clickhouseActionPrecheck(
                {
                  ...(databaseFacts
                    ? { databaseFacts: (id, database) => databaseFacts.call(catalog, id, database) }
                    : {}),
                  ...(userReadonly ? { userReadonly: (id) => userReadonly.call(catalog, id) } : {})
                },
                connectionId,
                action,
                locator
              );
            }
          }
        : {}),
      // A design writes too, so a read-only server user is refused before its review.
      ...(catalog?.userReadonly
        ? {
            designPrecheck: async (connectionId: string) => {
              const readonly = await catalog.userReadonly?.call(catalog, connectionId);
              if (readonly !== undefined && readonly !== 0) {
                throw new SqlTreeActionRefusal(SERVER_USER_READONLY_TEXT);
              }
            }
          }
        : {})
    },
    // A result's sources from the text that ran, for the lookups.
    textSources: ({ database, text, columns }) => clickhouseColumnSources(text, database, columns),
    // The Explain menu shows Analyze only where the probe answered `supported`.
    ...(parts.run
      ? {
          explainSupport: async (input: { connectionId: string }, signal?: AbortSignal) => ({
            serverVersion: null,
            analyze: await analyzeSupportOf(
              parts.run as ClickhouseRunDeps,
              input.connectionId,
              signal
            )
          })
        }
      : {}),
    // A run's query ID is its operation ID (`ClickhouseReads.run`), so the log finds it by that.
    ...(queryLogProfile
      ? {
          runProfile: (input, signal) =>
            queryLogProfile(
              {
                connectionId: input.connectionId,
                queryId: input.operationId,
                executedAt: input.executedAt
              },
              signal
            )
        }
      : {}),
    ...(catalog
      ? {
          /**
           * Browse's `SELECT * FROM db.name LIMIT 100`, from the stored description or the locator,
           * with no wait on the server. A describe in the background stores
           * the object's description again for the details and the next Browse.
           */
          browse: async (connectionId, locator): Promise<SqlRequest> => {
            if (locator.providerId !== CLICKHOUSE_PROVIDER_ID) {
              throw new TRPCError({
                code: 'BAD_REQUEST',
                message: 'The locator is not ClickHouse'
              });
            }
            const stored = (await catalog.storedBrowse?.(connectionId, locator)) ?? null;
            describeInBackground(
              `${connectionId}\u0000${JSON.stringify(locator)}`,
              stored?.describedAt ?? null,
              () => catalog.describe(connectionId, locator)
            );
            return {
              version: 1,
              providerId: CLICKHOUSE_PROVIDER_ID,
              kind: 'sql',
              database: locator.database,
              schema: null,
              text: stored?.browse.sql ?? clickhouseBrowseSql(locator),
              parameters: []
            };
          }
        }
      : {})
  };
}
