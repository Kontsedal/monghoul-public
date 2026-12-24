/**
 * A SQL draft's grid mutation routes: `editState`, `prepare`, `discard` and `applyBatch`. Answers
 * hold opaque row tokens and are never stored, so a restored tab has no edit authority and no
 * token reaches an export, log or MCP answer.
 */
import { CH_MUTATION_LIMITS } from '@shared/providers/clickhouse/clickhouseLimits';
import type { ClickhouseMutationRequest } from '@shared/providers/clickhouse/clickhouseRequest';
import {
  PG_MUTATION_LIMITS,
  type PgApplyAnswer,
  type PgPreparedMutation,
  type PgResultEdit
} from '@shared/providers/postgresql/postgresqlEdit';
import type { PostgresqlMutationRequest } from '@shared/providers/postgresql/postgresqlRequest';
import { EDIT_SNAPSHOT_EXPIRED, PREVIEW_EXPIRED } from '@shared/providers/providerErrors';
import {
  CLICKHOUSE_PROVIDER_ID,
  POSTGRESQL_PROVIDER_ID,
  SQLITE_PROVIDER_ID
} from '@shared/providers/providerTypes';
import type { SqlResult } from '@shared/providers/sql/sqlResult';
import type { SqliteMutationRequest } from '@shared/providers/sqlite/sqliteRequest';
import type { WriteReceipt } from '@shared/providers/writeReceipts';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import {
  MutationError,
  SNAPSHOT_EXPIRED_TEXT,
  StaleProfileRevisionError
} from '../../providers/providerUnavailable';
import type { CoordinatedOutcome, QueryRunInput } from '../../providers/run/queryRunCoordinator';
import {
  type MutationClaim,
  PREVIEW_EXPIRED_TEXT,
  type SqlMutationStore,
  type SqlPrepareRequest,
  type StoredMutationBatch
} from '../../providers/sql/writes/sqlMutationStore';
import { WRITES_UNAVAILABLE_TEXT } from '../../providers/sql/writes/sqlWriteRules';
import { procedure, router } from '../../trpc';
import type { WorkspaceModel } from '../../workspace/workspaceModel';
import { runErrorToTRPC } from '../runErrors';

/** A grid apply on a write-protected connection that came with no confirm. */
const PROTECTED_WRITE_TEXT = 'This connection is write-protected. Confirm the changes first.';

/** The profile a grid apply reads: what the route checks before the run. */
interface MutationProfile {
  id: string;
  writeProtection: boolean;
  target: { revision: number; config: { queryTimeoutMs: number } };
}

/** The request of a grid batch's apply, of either engine. */
type SqlMutationRequest =
  PostgresqlMutationRequest | ClickhouseMutationRequest | SqliteMutationRequest;

/** What the route gives the coordinator for an apply. */
export type SqlMutationInput = QueryRunInput<
  SqlMutationRequest,
  { snapshotId: string },
  MutationProfile
>;

/** An engine's apply; absent when the build has no runs of the engine. */
interface SqlMutationApply {
  /** The profile's name and write protection, for the review. */
  protectionOf(connectionId: string): Promise<{ name: string; writeProtected: boolean }>;
  /** The saved profile with its target, as a SQL run reads it. */
  profile(connectionId: string): Promise<MutationProfile>;
  run(input: SqlMutationInput): Promise<CoordinatedOutcome<SqlResult>>;
  /** A write's durable receipt, or null. */
  receiptOf(operationId: string): WriteReceipt | null;
}

/** One engine's grid edits: its snapshots, its claim store and its apply. */
interface SqlMutationEngine {
  /** The edit snapshots (`SqlEditSnapshots`). */
  edits: { view(operationId: string, currentRevision: number | undefined): PgResultEdit };
  /** The profile's configuration revision now, or null for no profile of the engine. */
  currentRevision(connectionId: string): number | null;
  /** The grid mutations (`PostgresqlMutations`, `ClickhouseMutations`). */
  mutations: Pick<
    SqlMutationStore<StoredMutationBatch>,
    'discard' | 'prepared' | 'claim' | 'release' | 'setPending'
  > & {
    prepare(
      request: SqlPrepareRequest
    ): Promise<Omit<PgPreparedMutation, 'connectionName' | 'writeProtected'>>;
  };
  apply?: SqlMutationApply;
}

export interface ProviderMutationsDeps {
  workspaceModel: Pick<WorkspaceModel, 'getTab'>;
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** PostgreSQL's edit snapshots (`PostgresqlEditSnapshots`). */
  edits: SqlMutationEngine['edits'];
  /** The profile's configuration revision now, or null for no PostgreSQL profile. */
  currentRevision(connectionId: string): number | null;
  /** ClickHouse's grid edits: its edit facts, its claim store and its apply. */
  clickhouse?: SqlMutationEngine;
  /** SQLite's grid edits: its edit facts, its claim store and its apply. */
  sqlite?: SqlMutationEngine;
  /** A grid apply commits alone, so it waits while the tab's transaction is open. */
  sessions?: { active(tabId: string): boolean };
  /** PostgreSQL's grid mutations (`PostgresqlMutations`). */
  mutations: SqlMutationEngine['mutations'];
  /** PostgreSQL's apply; absent when the build has no PostgreSQL runs. */
  apply?: SqlMutationApply;
}

/** An engine with the provider ID its requests name and its batch limit. */
type Engine = SqlMutationEngine & {
  providerId: SqlMutationRequest['providerId'];
  changes: number;
};

const editValueSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('value'), text: z.string() }),
  z.strictObject({ kind: z.literal('null') }),
  z.strictObject({ kind: z.literal('default') })
]);
const valuesSchema = z.record(z.string().min(1).max(64), editValueSchema);
const changeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('update'),
    rowToken: z.string().min(1).max(64),
    values: valuesSchema
  }),
  z.strictObject({ kind: z.literal('delete'), rowToken: z.string().min(1).max(64) }),
  z.strictObject({
    kind: z.literal('insert'),
    draftId: z.string().min(1).max(64),
    values: valuesSchema
  })
]);

const prepareInput = z.strictObject({
  tabId: z.string().min(1),
  operationId: z.string().min(1).max(200),
  snapshotId: z.string().min(1).max(64),
  // One more than the limit, so the batch's own check says how many there are.
  changes: z.array(changeSchema).max(PG_MUTATION_LIMITS.changes + 1)
});

const applyInput = z.strictObject({
  tabId: z.string().min(1),
  previewId: z.string().min(1).max(64),
  expectedDigest: z.string().regex(/^[0-9a-f]{64}$/),
  operationId: z.string().min(1).max(200),
  /** The user confirmed the write to a write-protected connection. */
  confirmedProtection: z.literal(true).optional()
});

const editStateInput = z.strictObject({
  tabId: z.string().min(1),
  operationId: z.string().min(1).max(200)
});

/** A grid batch while the tab's Manual-commit transaction is open. */
export const GRID_IN_SESSION_TEXT =
  "Grid changes commit on their own. Commit or roll back the tab's transaction first.";

export function createProviderMutationsRouter(deps: ProviderMutationsDeps) {
  const postgresql: Engine = {
    providerId: POSTGRESQL_PROVIDER_ID,
    changes: PG_MUTATION_LIMITS.changes,
    edits: deps.edits,
    currentRevision: deps.currentRevision,
    mutations: deps.mutations,
    ...(deps.apply ? { apply: deps.apply } : {})
  };
  const clickhouse: Engine | undefined = deps.clickhouse && {
    ...deps.clickhouse,
    providerId: CLICKHOUSE_PROVIDER_ID,
    changes: CH_MUTATION_LIMITS.changes
  };
  const sqlite: Engine | undefined = deps.sqlite && {
    ...deps.sqlite,
    providerId: SQLITE_PROVIDER_ID,
    changes: PG_MUTATION_LIMITS.changes
  };
  const engines = [postgresql, ...(clickhouse ? [clickhouse] : []), ...(sqlite ? [sqlite] : [])];

  /** The engine of a connection's provider, or undefined for one with no grid edits. */
  async function engineOf(connectionId: string): Promise<Engine | undefined> {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === POSTGRESQL_PROVIDER_ID) return postgresql;
    if (providerId === CLICKHOUSE_PROVIDER_ID) return clickhouse;
    if (providerId === SQLITE_PROVIDER_ID) return sqlite;
    return undefined;
  }

  /** The tab and its last result, or why there is no edit authority. */
  async function draftOf(tabId: string) {
    const tab = await deps.workspaceModel.getTab(tabId);
    if (tab?.type !== 'provider-query' || tab.unavailable) {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Provider tab ${tabId} not found` });
    }
    return tab;
  }

  /** A grid batch commits on its own: never beside the tab's open transaction. */
  function outsideSession(tabId: string): void {
    if (deps.sessions?.active(tabId)) {
      throw new TRPCError({ code: 'CONFLICT', message: GRID_IN_SESSION_TEXT });
    }
  }

  return router({
    /** Build the batch and a single-use 60 s preview; writes nothing and holds no lock. */
    prepare: procedure
      .input(prepareInput)
      .mutation(async ({ input, signal }): Promise<PgPreparedMutation> => {
        const tab = await draftOf(input.tabId);
        outsideSession(input.tabId);
        const result = tab.result;
        if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'The result changed. Run the query again to edit.'
          });
        }
        // A profile that is gone, or of an engine with no grid edits, has no snapshot.
        const engine = await engineOf(tab.connectionId);
        if (!engine) throw new MutationError(EDIT_SNAPSHOT_EXPIRED, SNAPSHOT_EXPIRED_TEXT);
        const prepared = await engine.mutations.prepare({
          tabId: input.tabId,
          operationId: input.operationId,
          connectionId: tab.connectionId,
          revision: engine.currentRevision(tab.connectionId),
          input: { snapshotId: input.snapshotId, changes: input.changes },
          ...(signal ? { signal } : {})
        });
        // The review names the connection and its protection.
        const protection = engine.apply
          ? await engine.apply.protectionOf(tab.connectionId).catch(() => null)
          : null;
        return {
          ...prepared,
          connectionName: protection?.name ?? '',
          // A failed lookup asks the confirm: the apply checks the profile again, and a batch it
          // finds protected needs the confirm.
          writeProtected: engine.apply ? (protection?.writeProtected ?? true) : false
        };
      }),

    /**
     * Claim the preview once and run the batch with its receipt. The same id answers its own run;
     * another id on a used preview is `MUTATION_CONSUMED`.
     */
    applyBatch: procedure.input(applyInput).mutation(async ({ input }): Promise<PgApplyAnswer> => {
      const tab = await draftOf(input.tabId);
      // The tab's engine claims and applies: a preview of another engine is not in its store.
      const engine = await engineOf(tab.connectionId);
      if (!engine) throw new MutationError(PREVIEW_EXPIRED, PREVIEW_EXPIRED_TEXT);
      const apply = engine.apply;
      if (!apply) {
        throw new TRPCError({ code: 'FORBIDDEN', message: WRITES_UNAVAILABLE_TEXT });
      }
      outsideSession(input.tabId);
      // A live preview must still match the tab, its profile and its revision before the claim.
      const live = engine.mutations.prepared(input.tabId, input.previewId);
      if (live) {
        const result = tab.result;
        if (!result || 'unavailable' in result || result.operationId !== live.operationId) {
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'The result changed. Run the query again to edit.'
          });
        }
        if (
          tab.connectionId !== live.connectionId ||
          engine.currentRevision(tab.connectionId) !== live.revision
        ) {
          throw new MutationError(EDIT_SNAPSHOT_EXPIRED, SNAPSHOT_EXPIRED_TEXT);
        }
      }
      let claim: MutationClaim;
      let claimed = false;
      /** A receipt answers a batch that ran before: after a restart, or a retry after its run. */
      let fromReceipt = false;
      try {
        const taken = engine.mutations.claim(
          input.tabId,
          input.previewId,
          input.operationId,
          input.expectedDigest
        );
        claimed = taken.kind === 'claimed';
        fromReceipt = taken.kind === 'retry' && apply.receiptOf(input.operationId) !== null;
        claim =
          taken.kind === 'retry'
            ? taken.claim
            : {
                previewId: input.previewId,
                tabId: input.tabId,
                operationId: input.operationId,
                connectionId: taken.batch.connectionId,
                database: taken.batch.database,
                digest: taken.batch.digest,
                snapshotId: taken.batch.snapshotId,
                revision: taken.batch.revision
              };
      } catch (error) {
        // After a restart no claim is known: an applied operation of this tab answers its
        // receipt.
        const receipt = apply.receiptOf(input.operationId);
        if (
          !(error instanceof MutationError && error.code === PREVIEW_EXPIRED) ||
          !receipt ||
          receipt.sourceTabId !== input.tabId
        ) {
          throw error;
        }
        fromReceipt = true;
        claim = {
          previewId: input.previewId,
          tabId: input.tabId,
          operationId: input.operationId,
          connectionId: receipt.targetConnectionId,
          database: receipt.targetDatabase,
          digest: input.expectedDigest,
          snapshotId: '',
          revision: receipt.configRevision
        };
      }
      let ran = false;
      try {
        const profile = await apply.profile(claim.connectionId).catch((error: unknown) => {
          if (error instanceof StaleProfileRevisionError) {
            throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
          }
          throw error;
        });
        // Only on the read's revision; a same-id retry is checked too, a receipt is not.
        if (!fromReceipt && profile.target.revision !== claim.revision) {
          throw new MutationError(EDIT_SNAPSHOT_EXPIRED, SNAPSHOT_EXPIRED_TEXT);
        }
        // A write-protected connection takes a batch the user confirmed only, on every
        // request: an honest retry sends its first request's confirm.
        if (profile.writeProtection && input.confirmedProtection !== true) {
          throw new TRPCError({ code: 'FORBIDDEN', message: PROTECTED_WRITE_TEXT });
        }
        const outcome = await apply
          .run({
            operationId: input.operationId,
            tabId: input.tabId,
            profile,
            configRevision: claim.revision,
            request: {
              version: 1,
              providerId: engine.providerId,
              kind: 'row-changes',
              database: claim.database,
              mutationId: input.previewId,
              digest: claim.digest
            },
            origin: 'user',
            owner: { kind: 'user' },
            authorization: { kind: 'user' },
            policy: { snapshotId: claim.snapshotId },
            executionOptions: {
              resultLimit: engine.changes,
              timeoutMs: profile.target.config.queryTimeoutMs
            },
            publication: 'mutation-receipt'
          })
          .catch(runErrorToTRPC);
        ran = outcome.state === 'completed';
        return {
          operationId: outcome.operationId,
          status: outcome.state === 'rejected' ? 'rejected' : outcome.status,
          result: outcome.result
        };
      } finally {
        // A claim whose run never started gives its preview up: a new review can follow.
        if (claimed && !ran) engine.mutations.release(input.previewId, false);
      }
    }),

    /** Forget the tab's preview in every engine's store, since the connection can change engines. */
    discard: procedure
      .input(
        z.strictObject({
          tabId: z.string().min(1),
          previewId: z.string().min(1).max(100).optional()
        })
      )
      .mutation(({ input }) => {
        for (const engine of engines) engine.mutations.discard(input.tabId, input.previewId);
      }),

    /** Pending grid changes, which make an assistant's close, detach and reattach refuse. */
    setPending: procedure
      .input(
        z.strictObject({
          tabId: z.string().min(1),
          count: z.number().int().min(0).max(PG_MUTATION_LIMITS.changes)
        })
      )
      .mutation(async ({ input }) => {
        const tab = await deps.workspaceModel.getTab(input.tabId);
        // A tab whose engine is not known keeps its count in the first store, PostgreSQL's: a
        // close guard must never lose a count it was given.
        const engine =
          (tab?.type === 'provider-query' ? await engineOf(tab.connectionId) : undefined) ??
          engines[0];
        for (const each of engines) {
          each.mutations.setPending(input.tabId, each === engine ? input.count : 0);
        }
      }),

    /** The snapshot's tokens and columns, or why the result cannot be edited. */
    editState: procedure.input(editStateInput).query(async ({ input }): Promise<PgResultEdit> => {
      const tab = await deps.workspaceModel.getTab(input.tabId);
      if (tab?.type !== 'provider-query' || tab.unavailable) {
        throw new TRPCError({
          code: 'NOT_FOUND',
          message: `Provider tab ${input.tabId} not found`
        });
      }
      // Each engine's own store answers.
      const engine = await engineOf(tab.connectionId);
      if (!engine) return { editable: false, refusal: 'expired' };
      const result = tab.result;
      if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
        return { editable: false, refusal: 'expired' };
      }
      return engine.edits.view(
        input.operationId,
        engine.currentRevision(tab.connectionId) ?? undefined
      );
    })
  });
}
