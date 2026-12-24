/**
 * The Explain menu of a SQL draft: the connection's choice and the menu that changes it.
 * The choice is the connection's provider UI state (`uiState.getProviderState`, its `explain`),
 * which the sidecar keeps per connection, so every tab of the connection and the next session run
 * Explain the same way. A pick shows at once and is saved in the background; Explain, the toolbar's
 * main part and the `query.explain` shortcut, reads the saved choice through the Run action.
 *
 * What the server takes (its version, ClickHouse's probe) is read when the menu first opens, once
 * per tab and connection; the sidecar keeps it per profile. The first open also loads the plan's
 * chunk (`planMembers`), so the plan of the Explain that follows draws at once.
 */
import { type Ctx, computed, createQuery, type ReadSignal, signal } from '@kontsedal/olas-core';
import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { planMembers } from '@renderer/features/sqlQuery/plan/providerQuery.plan';
import { sqlClientAdapterOf } from '@renderer/workspace/providers/sql/sqlClientAdapters';
import {
  defaultExplainChoice,
  type ExplainMenuSection,
  explainMenuOf
} from '@renderer/workspace/providers/sql/sqlExplainMenu';
import type { SqlExplainRequest, SqlExplainSupport } from '@shared/providers/sql/sqlExplain';

export interface ProviderExplainInputs {
  tabId: string;
  connectionId: ReadSignal<string | undefined>;
  providerId: ReadSignal<string | undefined>;
}

/** The title of a choice that was not saved. */
export const EXPLAIN_CHOICE_NOT_SAVED = 'The Explain choice was not saved';

export function createProviderExplain(ctx: Ctx, inputs: ProviderExplainInputs) {
  const engine = computed(() => sqlClientAdapterOf(inputs.providerId.value)?.explainOptions);
  const state = createQuery(ctx, providerStateQuery, {
    key: () => [inputs.connectionId.value as string],
    enabled: () => engine.value !== undefined && inputs.connectionId.value !== undefined
  });
  /** A pick this tab made, until the saved state holds it. */
  const picked = signal<{ connectionId: string; request: SqlExplainRequest } | null>(null);
  const support = signal<{ connectionId: string; answer: SqlExplainSupport } | null>(null);
  let asked: string | null = null;

  const choice = computed<SqlExplainRequest | null>(() => {
    const kind = engine.value;
    if (kind === undefined) return null;
    const pick = picked.value;
    if (pick && pick.connectionId === inputs.connectionId.value) return pick.request;
    return state.data.value?.explain ?? defaultExplainChoice(kind);
  });

  const menu = computed<ExplainMenuSection[] | null>(() => {
    const kind = engine.value;
    const current = choice.value;
    // The choice is the connection's: a draft with no connection has no menu.
    if (kind === undefined || current === null || inputs.connectionId.value === undefined) {
      return null;
    }
    const known = support.value;
    return explainMenuOf(
      kind,
      current,
      known && known.connectionId === inputs.connectionId.value ? known.answer : null
    );
  });

  return {
    /** The menu's sections, or null for an engine with no Explain menu (SQLite). */
    explainMenu: menu,
    /** The choice runs the statement to measure it: Explain's title says so. */
    explainAnalyzes: computed(() => choice.value?.mode === 'analyze'),
    /** The menu opens: read what the server takes, once per connection. */
    openExplainMenu(): void {
      // A failed load shows when a plan comes: the result's own load reports it.
      planMembers.load().catch(() => undefined);
      const connectionId = inputs.connectionId.peek();
      if (connectionId === undefined || engine.peek() === undefined || asked === connectionId) {
        return;
      }
      asked = connectionId;
      void ctx.deps.trpc.providerTabs.explainSupport
        .query({ tabId: inputs.tabId })
        .then((answer) => support.set({ connectionId, answer }))
        .catch(() => {
          // A failed read leaves every option on; the run refuses one the server lacks.
          asked = null;
        });
    },
    /** Make `next` the connection's choice: at once in this tab, then saved. */
    chooseExplain(next: SqlExplainRequest): void {
      const connectionId = inputs.connectionId.peek();
      if (connectionId === undefined) return;
      picked.set({ connectionId, request: next });
      // The cached state takes the pick too, so an Explain sent before the save lands runs it.
      const cache = bindFor(ctx.deps.trpc, providerStateQuery);
      const cached = cache.peek(connectionId);
      if (cached !== undefined) cache.write(connectionId, () => ({ ...cached, explain: next }));
      void ctx.deps.trpc.uiState.setProviderExplain
        .mutate({ connectionId, explain: next })
        .catch((error: unknown) => {
          void cache.invalidate(connectionId);
          ctx.deps.toast.error(EXPLAIN_CHOICE_NOT_SAVED, {
            detail: error instanceof Error ? error.message : String(error)
          });
        });
    }
  };
}

export type ProviderExplain = ReturnType<typeof createProviderExplain>;
