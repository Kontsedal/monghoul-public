/**
 * The profile of a draft's last run: what the server's own log says it read, returned and used. The
 * route reads the tab's result by operation (as `providerTabsSources.ts` does) and asks the
 * engine's adapter; only ClickHouse has one (its query ID is the operation ID; it reads
 * `system.query_log` read-only). The answer is a state, never a server error: `found`, `pending`,
 * `no-access`, `unavailable` or `failed`; a replaced result and an engine with no log are refused.
 * `explainSupport` answers what the server takes of Explain (PostgreSQL's version, ClickHouse's
 * `EXPLAIN ANALYZE` probe), cached per profile.
 */
import type { ClickhouseQueryLogProfileState } from '@shared/providers/clickhouse/clickhouseQueryLog';
import type { SqlExplainSupport } from '@shared/providers/sql/sqlExplain';
import { TRPCError } from '@trpc/server';
import z from 'zod';
import { ProviderCapabilityError } from '../../providers/providerUnavailable';
import type { SqlProviderAdapter } from '../../providers/sql/run/sqlProviders';
import { procedure } from '../../trpc';
import type { ProviderTabGuards } from './providerTabsShared';

/** The refusal of a result that a later run replaced. */
const PROFILE_RESULT_CHANGED_TEXT =
  'The result changed: the query ran again. Ask for the profile of the new result.';

/** The run is named by its tab and its operation, never by a query ID the window sends. */
const runProfileInput = z.strictObject({
  tabId: z.string().min(1),
  operationId: z.string().min(1).max(200)
});

const explainSupportInput = z.strictObject({ tabId: z.string().min(1) });

export function providerTabProfileProcedures(guards: ProviderTabGuards) {
  return {
    /** What the tab's server takes of Explain; it reads the server at most once a profile. */
    explainSupport: procedure
      .input(explainSupportInput)
      .query(async ({ input, signal }): Promise<SqlExplainSupport> => {
        const { tab, adapter } = await guards.writableTab(input.tabId);
        const engine = adapter as SqlProviderAdapter;
        if (!engine.explainSupport) return { serverVersion: null };
        return engine.explainSupport(
          { connectionId: tab.connectionId, database: tab.request.database },
          signal
        );
      }),
    /**
     * The profile of the tab's last run from the server's query log. It waits up to about ten
     * seconds for the server to write the row, then answers `pending`.
     */
    runProfile: procedure
      .input(runProfileInput)
      .query(async ({ input, signal }): Promise<ClickhouseQueryLogProfileState> => {
        const { tab, adapter } = await guards.writableTab(input.tabId);
        const engine = adapter as SqlProviderAdapter;
        const result = tab.result;
        if (!result || 'unavailable' in result || result.operationId !== input.operationId) {
          throw new TRPCError({ code: 'CONFLICT', message: PROFILE_RESULT_CHANGED_TEXT });
        }
        if (!engine.runProfile) {
          throw new ProviderCapabilityError(tab.connectionId, engine.providerId, 'run profile');
        }
        return engine.runProfile(
          {
            connectionId: tab.connectionId,
            operationId: input.operationId,
            executedAt: result.executedAt
          },
          signal
        );
      })
  };
}
