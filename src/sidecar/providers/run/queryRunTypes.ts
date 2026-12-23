/** The types of a query run; `queryRunCoordinator.ts` re-exports them. */

import type { ActivityRenamed } from '@shared/activity';
import type { ProviderTabExecution } from '@shared/providers/providerTab';
import type {
  ProviderExecutionOptions,
  RunAuthorization,
  RunOwner
} from '@shared/providers/queryRun';
import type { QueryResult } from '@shared/types';
import type { ActivityBegin, ActivityFinish } from '../../operations/operationLogsService';
import type { ProviderTabResults } from './providerTabResults';

/** A native request; each provider narrows it (MongoRequest for MongoDB). */
export interface ProviderRequest {
  providerId: string;
  kind: string;
  /** The database the request runs against, when the provider has one (MongoDB does). */
  database?: string;
}

/** The input of one run. The route or MCP tool builds it on the server. */
export interface QueryRunInput<TRequest extends ProviderRequest, TPolicy, TProfile> {
  operationId: string;
  tabId?: string;
  /** The saved profile, resolved by the route. Its provider decides the executor. */
  profile: TProfile & { id: string; providerId?: string };
  configRevision: number;
  request: TRequest;
  /** Audit attribution: who wrote the request. */
  origin: 'user' | 'mcp';
  owner: RunOwner;
  policy: TPolicy;
  authorization: RunAuthorization;
  executionOptions: ProviderExecutionOptions;
  /**
   * `mutation-receipt`: a grid batch's apply. It holds its tab as a write does, but never
   * writes the tab's result or its executing mark, and a refusal never shows on the tab.
   */
  publication: 'query-result' | 'mutation-receipt';
  /**
   * The run claims a query review reserved under this ID (`providerApprovals`). Only a claim
   * may take a reserved ID.
   */
  reviewClaim?: true;
  /**
   * No outcome or identity is kept once settled, so thousands of import batches fill no registry.
   */
  ephemeral?: true;
  /**
   * The signal of the run that owns this one, such as a SQL script's: its abort stops
   * this run with the same reason.
   */
  parentSignal?: AbortSignal;
  /** The log row of a run that is no query; absent means `query` `execute`, `none` means no row. */
  activity?:
    | 'none'
    | {
        category: 'administration';
        /** `create` and `index` are the table dialogs'. */
        action: 'create' | 'index' | 'drop' | 'rename' | 'other';
        source: 'sidebar';
        renamedTo?: ActivityRenamed;
      };
}

/** What the executor sees while it runs. Progress and results go back as its return value. */
export interface ProviderRunContext {
  operationId: string;
  signal: AbortSignal;
  /**
   * `signal` less the deadline: Stop, a newer run, the parent run and the shutdown abort it. A
   * connect waits on it, because a connect has its own time limit and its own error, and the run's
   * deadline would hide that error behind a query timeout. Absent: the connect waits on `signal`.
   */
  stopSignal?: AbortSignal;
  /** `Date.now()` time when the run's budget ends. */
  deadlineAt: number;
  /** `Date.now()` time when the coordinator admitted the run. */
  startedAt: number;
  owner: RunOwner;
  /**
   * A write's COMMIT went out: a stop has no effect from here, so the operation
   * stops offering Cancel and shows Committing. Synchronous; it never throws.
   */
  committing(): void;
  /**
   * A ClickHouse write went out: only Stop, a newer run or the deadline end it now. Never throws.
   */
  sent?(): void;
  /**
   * The run sent a call that may write, which a run with no `isWrite` learns only as it runs.
   * From here a newer run of its tab is refused, as for a write, and does not stop it. Never throws.
   */
  writing?(): void;
  /** `done` of `total` parts and the row text; never 100, which settles it. Never throws. */
  progress?(done: number, total: number, text: string): void;
}

/**
 * What the database did, as the executor judged it. `unknown`: a write went out and no reply said
 * how it ended, or the run stopped after it sent one.
 */
type Verdict = 'success' | 'error' | 'cancelled' | 'unknown';

/** What publication stored. A failure never changes the verdict. */
export interface Publication {
  /** The tab shows this run's result. */
  published: boolean;
  /** The step that could not store, with its error text. */
  failure?: { step: 'tab-result'; message: string };
}

/** One finished run, as the executor reports it. The executor never throws. */
export interface ExecutorOutcome<TResult = QueryResult> {
  status: Verdict;
  /** The tab payload, built once for the tab, the MCP answer and the caller. */
  result: TResult;
  /** The failure text; absent on success. */
  message?: string;
  /** The raw failure, for the diagnostic log. */
  error?: unknown;
}

/** What an executor gives the log row at start; the coordinator adds the identity. */
type QueryLogStart = Pick<
  ActivityBegin,
  'providerId' | 'origin' | 'target' | 'request' | 'command'
>;

export type { ProviderTabResults } from './providerTabResults';

type ResultOf<TOutcome> = TOutcome extends ExecutorOutcome<infer TResult> ? TResult : never;

/**
 * An executor as the coordinator's registry holds it, whatever its request, policy, profile and
 * result. Every executor is one, because `QueryExecutor` declares its members as methods, and
 * TypeScript checks a method's parameters both ways.
 */
export type AnyQueryExecutor = QueryExecutor<
  ProviderRequest,
  unknown,
  unknown,
  ExecutorOutcome<unknown>
>;

/** A provider's query execution. One per provider ID in the coordinator's registry. */
export interface QueryExecutor<
  TRequest extends ProviderRequest,
  TPolicy,
  TProfile,
  TOutcome extends ExecutorOutcome<unknown> = ExecutorOutcome
> {
  readonly providerId: string;
  /**
   * The request kind this executor runs, such as `row-changes`; absent: every other kind
   * of its provider. The coordinator picks the executor by the provider and the kind.
   */
  readonly requestKind?: string;
  /** What the run adds to its tab's executing mark: a script says so. */
  executionMark?(
    input: QueryRunInput<TRequest, TPolicy, TProfile>
  ): Pick<ProviderTabExecution, 'script'> | undefined;
  /** The operation's title and description, for the operations row. */
  describe(input: QueryRunInput<TRequest, TPolicy, TProfile>): { title: string; progress: string };
  /**
   * The canonical execution digest of the run: an
   * operation ID reused with another digest is REQUEST_CONFLICT.
   */
  digest(input: QueryRunInput<TRequest, TPolicy, TProfile>): string;
  /**
   * A refusal before registration, or undefined. No side effects. `result` replaces the plain
   * denial the tab and the caller get, when the provider's refusal has a state of its own.
   */
  refuse(
    input: QueryRunInput<TRequest, TPolicy, TProfile>
  ): { message: string; result?: ResultOf<TOutcome> } | undefined;
  /** The provider's tab writes; absent: the MongoDB query tab's (`WorkspaceModel`). */
  tabResults?: ProviderTabResults<ResultOf<TOutcome>>;
  /** The result of a refusal that brings none of its own; absent: the MongoDB tab's error. */
  refusalResult?(
    input: QueryRunInput<TRequest, TPolicy, TProfile>,
    message: string
  ): ResultOf<TOutcome>;
  /**
   * The result of a run whose executor threw or whose publication failed; absent: the MongoDB
   * tab's error.
   */
  failedResult?(
    input: QueryRunInput<TRequest, TPolicy, TProfile>,
    message: string
  ): ResultOf<TOutcome>;
  /**
   * Whether the run writes. A write is never superseded: another run of its
   * tab is refused with `writeBusy` while it runs, and a failed publication keeps its outcome.
   */
  isWrite?(input: QueryRunInput<TRequest, TPolicy, TProfile>): boolean;
  /**
   * Whether a run that `isWrite` did not name may have written, judged after it ran. A failed
   * publication keeps its outcome, as it keeps a write's.
   */
  wrote?(input: QueryRunInput<TRequest, TPolicy, TProfile>, outcome: TOutcome): boolean;
  /** The refusal of a run on a tab whose write still runs (`WRITE_IN_PROGRESS`). */
  writeBusy?(input: QueryRunInput<TRequest, TPolicy, TProfile>): {
    message: string;
    result: ResultOf<TOutcome>;
  };
  /** The answer of an id the registry forgot, from a durable record such as a write receipt. */
  recorded?(input: QueryRunInput<TRequest, TPolicy, TProfile>): 'conflict' | TOutcome | undefined;
  /** Connect and run. A failure is an outcome, never a throw. */
  execute(
    input: QueryRunInput<TRequest, TPolicy, TProfile>,
    ctx: ProviderRunContext
  ): Promise<TOutcome>;
  /** Whether the tab may store the result documents on disk. */
  storesDocuments(input: QueryRunInput<TRequest, TPolicy, TProfile>): boolean;
  /** The start of the run's log row. Never throws for a valid input. */
  logStart(input: QueryRunInput<TRequest, TPolicy, TProfile>): QueryLogStart;
  /** The end of the run's log row. `superseded` marks a run a newer run of its tab replaced. */
  logFinish(
    input: QueryRunInput<TRequest, TPolicy, TProfile>,
    outcome: TOutcome,
    meta: { durationMs: number; superseded: boolean }
  ): Promise<ActivityFinish>;
  /** Telemetry, after the log row. Never throws. */
  track(
    input: QueryRunInput<TRequest, TPolicy, TProfile>,
    outcome: TOutcome,
    durationMs: number
  ): void;
}

/**
 * Where a run ran, kept with its outcome: `result_get` checks the MCP scope
 * against it, and finds the tab that may still hold the result.
 */
export interface RunTarget {
  providerId: string;
  connectionId: string;
  database?: string;
  /** The configuration revision the run read. */
  configRevision: number;
  tabId?: string;
}

/** What a caller gets back. `result` is this run's own result, whether or not the tab shows it. */
export type CoordinatedOutcome<TResult = QueryResult> =
  | {
      state: 'rejected';
      operationId: string;
      target: RunTarget;
      message: string;
      result: TResult;
      /** False when a run of the tab was in flight, so the tab does not show this refusal. */
      published: boolean;
    }
  | {
      state: 'completed';
      operationId: string;
      target: RunTarget;
      /** What the caller reports: the verdict, or `error` for a read whose result was lost. */
      status: Verdict;
      /** The executor's verdict, which publication never changes. The coordinator sets it. */
      verdict?: Verdict;
      /** What publication stored. The coordinator sets it. */
      publication?: Publication;
      result: TResult;
      operationLogId?: string;
      /** False when a newer run of the tab, or a closed tab, kept the result off the tab. */
      published: boolean;
    };

/**
 * An outcome of any provider, as the registry keeps it: a reader narrows its result by
 * `target.providerId`.
 */
export type AnyCoordinatedOutcome = CoordinatedOutcome<unknown>;
