/**
 * What the `providerTabs` routes share: their deps, the SQL provider table they ask, and the
 * checks every route makes: the profile is a SQL engine's that this build runs, the tab is an open
 * and readable provider tab, and a catalog refusal is the route's error. The routes are
 * `providerTabs.ts` (the draft), `providerTabsRun.ts` (Run and its review),
 * `providerTabsScript.ts` (Run all) and `providerTabsSources.ts` (a result's source tables).
 */
import { PROVIDER_UNAVAILABLE } from '@shared/providers/providerErrors';
import type { ProviderQueryTab } from '@shared/providers/providerTab';
import { isSqlProviderId } from '@shared/providers/sql/sqlRequest';
import { TRPCError } from '@trpc/server';
import type { ApprovalBroker } from '../../mcp/approval/approvalContract';
import { type ProviderRegistry, providerRegistry } from '../../providers/providerRegistry';
import {
  CatalogParentError,
  ProfileNotFoundError,
  ProviderUnavailableError,
  StaleProfileRevisionError,
  TabUnavailableError
} from '../../providers/providerUnavailable';
import type { EarlyStops } from '../../providers/run/queryRunEarlyStops';
import type { SqlProviderAdapter, SqlProviders } from '../../providers/sql/run/sqlProviders';
import type { WriteReviews } from '../../providers/writes/writeReviews';
import { ProviderTabNotFoundError } from '../../workspace/tabs/providerTabWrites';
import type { WorkspaceModel } from '../../workspace/workspaceModel';

export interface ProviderTabsDeps {
  workspaceModel: Pick<
    WorkspaceModel,
    'addProviderTab' | 'saveProviderRequest' | 'saveProviderView' | 'getTab'
  >;
  /** The provider a profile row names; undefined for no row. */
  providerOf(connectionId: string): Promise<string | undefined>;
  /** The build's registry; a test passes one without PostgreSQL. */
  registry?: ProviderRegistry;
  /** The SQL engines of this runtime: the runtime's one table. */
  sqlProviders: SqlProviders;
  /** Stop a run by its operation ID (the coordinator's stop); a target change uses it. */
  stopRun?: (operationId: string) => boolean;
  /**
   * The coordinator's early stops: a table dialog's design expects its run while the route plans
   * it, so a Stop in that time is kept and `stopRun` answers true.
   */
  earlyStops?: Pick<EarlyStops, 'expect' | 'has' | 'take'>;
  /** Whether a write runs on the tab: its target does not move meanwhile. */
  writeRunning?: (tabId: string) => boolean;
  /** The pending review of a tab: a Run of a draft under review is refused. */
  approvalBroker?: Pick<ApprovalBroker, 'findByTabId'>;
  /** The review tokens of writes; absent: a write that needs one is refused. */
  writeReviews?: WriteReviews;
}

/** The checks the provider tab routes share. */
export function providerTabGuards(deps: ProviderTabsDeps) {
  const registry = deps.registry ?? providerRegistry;
  const sql = deps.sqlProviders;

  /**
   * The profile must exist and be a SQL engine's this build runs; the answer is its adapter. A
   * MongoDB profile is BAD_REQUEST; a SQL engine the build leaves out is PROVIDER_UNAVAILABLE.
   */
  async function requireSqlProfile(connectionId: string): Promise<SqlProviderAdapter> {
    const providerId = await deps.providerOf(connectionId);
    if (providerId === undefined) {
      throw new TRPCError({
        code: 'NOT_FOUND',
        message: `Connection ${connectionId} not found`,
        cause: new ProfileNotFoundError(connectionId)
      });
    }
    const adapter = sql.of(providerId);
    if (adapter) return adapter;
    if (isSqlProviderId(providerId)) throw new ProviderUnavailableError(connectionId, providerId);
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: `Connection ${connectionId} is not a SQL connection`
    });
  }

  /**
   * The open provider tab with this ID, readable, on a profile that can take its writes, and the
   * profile's adapter. With `profileGone: 'allow'` a draft whose profile was deleted still takes
   * its own writes, as a MongoDB tab keeps its code; its adapter is
   * then null, and a run still needs the profile.
   */
  async function writableTab(
    tabId: string,
    options: { profileGone?: 'allow' } = {}
  ): Promise<{ tab: ProviderQueryTab; adapter: SqlProviderAdapter | null }> {
    const tab = await deps.workspaceModel.getTab(tabId);
    if (tab?.type !== 'provider-query') {
      throw new TRPCError({ code: 'NOT_FOUND', message: `Provider tab ${tabId} not found` });
    }
    if (tab.unavailable) throw new TabUnavailableError(tabId);
    if (
      options.profileGone === 'allow' &&
      (await deps.providerOf(tab.connectionId)) === undefined
    ) {
      return { tab, adapter: null };
    }
    return { tab, adapter: await requireSqlProfile(tab.connectionId) };
  }

  /** The parser's work; a parser that did not load answers PRECONDITION_FAILED. */
  async function parsed<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      // Its bounded message names no path.
      if ((error as { code?: unknown }).code === PROVIDER_UNAVAILABLE) {
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: (error as Error).message,
          cause: error
        });
      }
      throw error;
    }
  }

  return { registry, sql, requireSqlProfile, writableTab, parsed };
}

export type ProviderTabGuards = ReturnType<typeof providerTabGuards>;

/** A catalog read's refusal as the route's error. */
export function catalogError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  if (error instanceof StaleProfileRevisionError) {
    throw new TRPCError({ code: 'CONFLICT', message: error.message, cause: error });
  }
  if (error instanceof CatalogParentError) {
    throw new TRPCError({
      code: error.code === 'CATALOG_NOT_FOUND' ? 'NOT_FOUND' : 'FORBIDDEN',
      message: error.message,
      cause: error
    });
  }
  throw error;
}

/** A tab that left between the check and the write answers NOT_FOUND, as one that never was. */
export function notFound(error: unknown): never {
  if (error instanceof ProviderTabNotFoundError) {
    throw new TRPCError({ code: 'NOT_FOUND', message: error.message, cause: error });
  }
  throw error;
}

/** "This build has no <engine> run": the adapter, or the registry, leaves it out. */
export function noRun(adapter: SqlProviderAdapter): never {
  throw new TRPCError({
    code: 'PRECONDITION_FAILED',
    message: `This build has no ${adapter.displayName}`
  });
}
