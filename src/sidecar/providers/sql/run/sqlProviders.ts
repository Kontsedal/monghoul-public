/**
 * The SQL provider table: one adapter per engine, so shared routes and MCP tools never test a
 * provider id. `sqlProviderTable.ts` builds it; a test passes its own adapter.
 */

import type { ClickhouseQueryLogProfileState } from '@shared/providers/clickhouse/clickhouseQueryLog';
import type { DraftSourceLocator, PostgresqlRelationLocator } from '@shared/providers/providerTab';
import type { SqlAnalysis } from '@shared/providers/sql/sqlAnalysis';
import type { SqlExplainRequest, SqlExplainSupport } from '@shared/providers/sql/sqlExplain';
import type { SqlParameterTypes } from '@shared/providers/sql/sqlParameterTypes';
import type { SqlParameter, SqlProviderId, SqlRequest } from '@shared/providers/sql/sqlRequest';
import type { SqlResult, SqlResultClass } from '@shared/providers/sql/sqlResult';
import type { SqlScriptOnError, SqlScriptRequest } from '@shared/providers/sql/sqlScript';
import type { SqlSessionCommitAnswer, SqlSessionSnapshot } from '@shared/providers/sql/sqlSession';
import type { SqlTreeActionId, SqlTreeActionTarget } from '@shared/providers/sql/sqlTreeAction';
import type z from 'zod';
import type { CoordinatedOutcome } from '../../run/queryRunCoordinator';
import type { QueryRunInput } from '../../run/queryRunTypes';

/** The editor's selection and caret in the source, in UTF-16 units. */
export interface SqlSourceOffsets {
  selectionStart: number;
  selectionEnd: number;
  cursorOffset: number;
}

/** The statement a run sends and its place in the source. Engines may add their own fields. */
export interface SqlRunPlan {
  /** The executed text: the statement, with an Explain prefix before it. */
  text: string;
  sourceStartUtf16: number;
  sourceEndUtf16: number;
  /** The length of the text put before the statement: 0, or the Explain prefix's. */
  prefixUtf16: number;
  /** What Explain asked the server for; absent for a Run. */
  explain?: SqlExplainRequest;
  /** What the shared code reads of the statement. */
  facts: SqlPlanFacts;
  /** The bound values in the engine's order, exactly what is sent and logged. Absent when none. */
  bind?: SqlParameter[];
}

/** A planned script: its statements in order, and the part of the text it covers. */
export interface SqlScriptPlan {
  steps: SqlRunPlan[];
  sourceStartUtf16: number;
  sourceEndUtf16: number;
}

/** What the shared code reads of a plan: the class, the command, the destructive review. */
export interface SqlPlanFacts {
  statementClass: SqlResultClass;
  command: string;
  /** The write needs the user's review whatever the profile says. */
  destructive: boolean;
  /** It runs outside a transaction block only: VACUUM, CONCURRENTLY. */
  noTransaction?: true;
}

/** Why a write needs the user's review: the engine's reason code and its label. */
export interface SqlReviewReason {
  code: string;
  label: string;
}

/** The saved profile of a run, as the shared code reads it. An engine's profile holds more. */
export interface SqlRunProfile {
  id: string;
  providerId: SqlProviderId;
  name: string;
  target: {
    connectionId: string;
    revision: number;
    config: {
      resultCap: number;
      queryTimeoutMs: number;
      accessMode: 'read-only' | 'read-write';
      /** Run on open: absent is on. */
      autoRunOnOpen?: boolean;
    };
  };
  /** The profile's write protection: a write needs the user's review. */
  writeProtection: boolean;
}

/** The engine's run policy; shared code adds the fields every engine knows. */
type SqlRunPolicy = object;

/** A run's input, typed by the engine's policy and profile; erased in the provider table. */
export type SqlRunInput<
  TPolicy extends SqlRunPolicy = SqlRunPolicy,
  TProfile extends SqlRunProfile = SqlRunProfile
> = QueryRunInput<SqlRequest, TPolicy, TProfile>;

/** A tab's open transaction, as the routes reach it. */
export interface SqlRunSession {
  snapshot(tabId: string): SqlSessionSnapshot;
  /** An open transaction or a BEGIN on the wire. */
  active(tabId: string): boolean;
  /** The tab's commit mode, which the sidecar keeps. */
  setManual(tabId: string, manual: boolean): void;
  begin(tabId: string, profile: SqlRunProfile, database: string): Promise<void>;
  commit(
    tabId: string,
    profile: SqlRunProfile,
    configRevision: number
  ): Promise<SqlSessionCommitAnswer>;
  rollback(tabId: string): Promise<boolean>;
}

/**
 * The run of a SQL statement: the draft route, MCP's `query_execute` and a review's claim.
 *
 * An engine's adapter implements it with its own policy and profile types, so the compiler checks
 * that its `run` takes what its `policyOf` and `profile` give. The provider table holds it erased:
 * a caller builds a run's input from the same adapter's `profile` and `policyOf`.
 */
export interface SqlRun<
  TPolicy extends SqlRunPolicy = SqlRunPolicy,
  TProfile extends SqlRunProfile = SqlRunProfile
> {
  /**
   * The plan of a run at `offsets`. Throws `SqlSelectionError`, `StatementNotSupportedError`, or
   * a `PROVIDER_UNAVAILABLE` error when the parser did not load.
   */
  plan(
    source: string,
    offsets: SqlSourceOffsets,
    options: {
      explain: boolean;
      /** The requested Explain, checked by the engine; absent means its default. */
      request?: SqlExplainRequest;
      parameters: SqlRequest['parameters'];
      writes: boolean;
      /** Code the server cannot show runs, such as PostgreSQL's DO and CALL: the user's draft. */
      opaqueCode?: boolean;
      /** Runs in the tab's transaction. `open` false: Manual commit with none open yet. */
      session?: { schema: string | null; open?: boolean };
      /** The commands that run outside a transaction: `all` (the user), `light` (MCP). */
      maintenance?: 'all' | 'light';
    }
  ): Promise<SqlRunPlan>;
  /** The run policy of a planned statement, for the executor. */
  policyOf(
    plan: SqlRunPlan,
    logOrigin: 'user' | 'mcp',
    requestRevision?: number,
    reviewed?: boolean
  ): TPolicy;
  /** Why a planned write needs the user's review; none for a read. */
  reasons(plan: SqlRunPlan): SqlReviewReason[];
  /** Each written target's schema; `undefined` when the engine cannot name them all. */
  targetSchemas?(plan: SqlRunPlan): Array<string | null> | undefined;
  /** Throws `PasswordRequiredError` or `StaleProfileRevisionError`. */
  profile(connectionId: string): Promise<TProfile>;
  run(input: SqlRunInput<TPolicy, TProfile>): Promise<CoordinatedOutcome<SqlResult>>;
  /** Why the server does not run a planned Explain, or null; asked before the run. */
  explainRefusal?(
    connectionId: string,
    plan: SqlRunPlan,
    signal?: AbortSignal
  ): Promise<string | null>;
  /**
   * Every statement of the selection, else the whole text. Absent when the engine runs no script.
   */
  planScript?(
    source: string,
    offsets: SqlSourceOffsets,
    options: {
      parameters: SqlRequest['parameters'];
      writes: boolean;
      /** The script runs in one transaction. */
      transaction?: boolean;
      /** The tab's schema, which each statement sets. */
      schema?: string | null;
      /** Code the server cannot show runs. */
      opaqueCode?: boolean;
      /** The commands that run outside a transaction. */
      maintenance?: 'all' | 'light';
    }
  ): Promise<SqlScriptPlan>;
  runScript?(input: SqlScriptInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** A tab's open transaction: PostgreSQL; absent, the engine has none. */
  session?: SqlRunSession;
  /** The write receipt of an operation ID, or null. */
  receiptOf?(operationId: string): { submittedDigest: string; requesterId?: string } | null;
}

/** The source tables of a result's columns (PostgreSQL's Open table and lookups). */
export interface SqlResultRelations {
  /** The relation of a table OID in one database; `null` for none. */
  relationOf(
    connectionId: string,
    database: string,
    relationOid: string,
    signal?: AbortSignal
  ): Promise<PostgresqlRelationLocator | null>;
  /** The table and column of each pair in one database; a pair the database lacks is left out. */
  resultSources(
    connectionId: string,
    database: string,
    pairs: readonly { relationOid: string; attributeNumber: number }[],
    signal?: AbortSignal
  ): Promise<
    { relationOid: string; attributeNumber: number; schema: string; name: string; column: string }[]
  >;
  /** The indexes of `relations` the statement reads more than once; null when unclear. */
  readMoreThanOnce?(
    text: string,
    relations: readonly { schema: string; name: string }[]
  ): Promise<ReadonlySet<number> | null>;
}

/** One SQL engine's adapter. A part the engine or the build does not have is absent. */
export interface SqlProviderAdapter {
  readonly providerId: SqlProviderId;
  /** Pure: a tree action's statement and target. Throws `SqlTreeActionRefusal`. */
  readonly actions?: {
    target(action: SqlTreeActionId, locator: unknown, newName?: string): SqlTreeActionTarget;
    /** A server check before the action is offered and run, such as a non-empty database. */
    precheck?(connectionId: string, action: SqlTreeActionId, locator: unknown): Promise<void>;
    /** A server check of a table design before review and run. */
    designPrecheck?(connectionId: string): Promise<void>;
  };
  /** The engine's name in a refusal, such as "PostgreSQL". */
  readonly displayName: string;
  /** The strict schema of the engine's request. */
  readonly requestSchema: z.ZodType<SqlRequest>;
  readonly run?: SqlRun;
  /** The editor's analysis of the source: its statements and the one a run takes. */
  readonly analysis?: {
    analyze(input: {
      text: string;
      requestRevision: number;
      selectionStart: number;
      selectionEnd: number;
      cursorOffset: number;
    }): Promise<SqlAnalysis>;
  };
  /** Browse's request for a relation: one describe, no run. */
  readonly browse?: (
    connectionId: string,
    locator: DraftSourceLocator,
    signal?: AbortSignal
  ) => Promise<SqlRequest>;
  readonly relations?: SqlResultRelations;
  /**
   * The server's types for a draft's parameters, by profile revision. Absent when the text names
   * them.
   */
  readonly describeParameters?: (
    input: { connectionId: string; database: string; schema: string | null; text: string },
    signal?: AbortSignal
  ) => Promise<SqlParameterTypes & { revision: number | null }>;
  /** Why an assistant may not run the text beyond the plan's refusals, or null. */
  readonly assistantRefusal?: (text: string) => string | null;
  /** The databases and table functions a statement names, for an assistant allowlist. */
  readonly namedTargets?: (
    text: string,
    /** The plan of the text, when the caller has one: PostgreSQL reads its parse tree. */
    plan?: SqlRunPlan
  ) => { databases: string[]; tableFunctions: string[] } | null;
  /**
   * A server-wide read such as `pg_stat_activity`, which an assistant with a partial allowlist may
   * not run.
   */
  readonly serverWideRead?: (
    text: string,
    /** The request's database: ClickHouse reads `processes` there as `system.processes`. */
    database: string,
    plan?: SqlRunPlan
  ) => string | null;
  /** Each result column's table and column from the text, for an engine whose server names none. */
  readonly textSources?: (input: {
    database: string;
    text: string;
    columns: readonly { id: string; name: string }[];
  }) => Record<string, { collection: string; column: string }>;
  /** A finished run's profile from the server's own log, by operation id. */
  readonly runProfile?: (
    input: { connectionId: string; operationId: string; executedAt: string },
    signal?: AbortSignal
  ) => Promise<ClickhouseQueryLogProfileState>;
  /** What the server supports of Explain. Never throws: an unknown server answers so. */
  readonly explainSupport?: (
    input: { connectionId: string; database: string },
    signal?: AbortSignal
  ) => Promise<SqlExplainSupport>;
}

/** The SQL engines of one runtime, by provider ID. */
export interface SqlProviders {
  of(providerId: string | undefined): SqlProviderAdapter | undefined;
  readonly ids: readonly SqlProviderId[];
}

/** A table of adapters; a second adapter of one provider is a programming error. */
export function createSqlProviders(adapters: readonly SqlProviderAdapter[]): SqlProviders {
  const byId = new Map<string, SqlProviderAdapter>();
  for (const adapter of adapters) {
    if (byId.has(adapter.providerId)) {
      throw new Error(`Two SQL adapters for ${adapter.providerId}`);
    }
    byId.set(adapter.providerId, adapter);
  }
  return {
    of: (providerId) => (providerId === undefined ? undefined : byId.get(providerId)),
    ids: [...byId.keys()] as SqlProviderId[]
  };
}

/** One planned statement of a script and its run policy. */
export interface SqlScriptStepPlan {
  plan: SqlRunPlan;
  policy: SqlRunPolicy;
}

/** The policy of a script's run: its statements and what the route decided about them. */
export interface SqlScriptPolicy {
  steps: SqlScriptStepPlan[];
  onError: SqlScriptOnError;
  /** Each statement in its own savepoint in the open Manual-commit transaction. */
  inSession?: true;
  logOrigin: 'user' | 'mcp';
  /** The strongest class of its statements: a write's when one of them writes. */
  statementClass: 'read' | 'dml' | 'ddl';
  /** One of its statements needs the user's review whatever the profile says. */
  destructive: boolean;
  /** The route consumed the user's review of the script. */
  reviewed: boolean;
  requestRevision: number;
  requestedResultLimit: number | null;
  /** The time limit of each statement; the script's own limit is the run's. */
  stepTimeoutMs: number;
  sourceStartUtf16: number;
  sourceEndUtf16: number;
}

/** The profile a script reads: the shared run profile, with the engine's own parts. */
export type SqlScriptProfile = SqlRunProfile & { storeResultDocs: 'on' | 'off' };

export type SqlScriptInput = QueryRunInput<SqlScriptRequest, SqlScriptPolicy, SqlScriptProfile>;
