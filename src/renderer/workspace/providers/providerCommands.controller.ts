/**
 * The root's command owner: one per window root, attached once, living as long as the document, so
 * a suspended tab, unmounted view or closed builder never ends a save or run it started. It holds
 * the save lanes (`saveLanes.ts`, drained on close through `pendingWrites`) and the Run action
 * (`runSubmissions.ts`), which receives `tab:execute-start` and `tab:execute-complete`, so the
 * strip and the toolbar read one running state. Controllers reach it through `ctx.deps.commands`
 * (`commandPort.ts`), filled before the tab collection is built; the first call attaches it.
 */
import { defineController } from '@kontsedal/olas-core';
import { providerStateQuery } from '@renderer/data/queries/catalog/postgresqlCatalog';
import {
  profilesQuery,
  providerProfilesListQuery
} from '@renderer/data/queries/connections/providerProfiles';
import { bindFor } from '@renderer/data/queries/rootQueries';
import { tabGetQuery } from '@renderer/data/queries/tab';
import type { AppDeps } from '@renderer/platform/deps';
import { createPendingEdits, type PendingEdits } from './pendingEdits';
import { createRedisConsoleLane, type RedisConsoleLane } from './redis/redisConsoleLane';
import { createRunSubmissions, type RunEnv } from './runSubmissions';
import { createSaveLanes, type SaveLanes } from './saveLanes';
import { askSessionPassword } from './sessionPassword';

/** The deps the Run action reads. */
export type RunDeps = Pick<
  AppDeps,
  'trpc' | 'editorBuffer' | 'confirm' | 'toast' | 'passwordPrompt' | 'tips'
>;

/** The Run action's env over a window's deps; tests build their port with it too. */
export function runEnvFor(
  deps: RunDeps,
  lanes: SaveLanes,
  pendingEdits?: PendingEdits,
  consoleLane: RedisConsoleLane = createRedisConsoleLane({
    saveConsole: (vars) => deps.trpc.redisTabs.saveConsole.mutate(vars)
  })
): RunEnv {
  return {
    lanes,
    consoleLane,
    // A tab with pending grid edits asks before it runs again.
    ...(pendingEdits
      ? {
          beforeRun: (tabId: string) =>
            pendingEdits.ask(
              tabId,
              {
                confirm: (options) => deps.confirm.ask(options),
                toastError: (message, detail) => deps.toast.error(message, { detail })
              },
              'Running the query again'
            )
        }
      : {}),
    record: async (tabId) => {
      const tab = await bindFor(deps.trpc, tabGetQuery).prefetch(tabId);
      return tab?.type === 'query' || tab?.type === 'provider-query' || tab?.type === 'redis'
        ? tab
        : null;
    },
    connection: async (connectionId) => {
      const connections = await bindFor(deps.trpc, profilesQuery).prefetch();
      return connections?.find((c) => c.id === connectionId);
    },
    code: (tabId) => deps.editorBuffer.getCode(tabId),
    confirm: (options) => deps.confirm.ask(options),
    toastError: (message, detail) =>
      detail === undefined ? deps.toast.error(message) : deps.toast.error(message, { detail }),
    execute: (vars) => deps.trpc.tab.execute.mutate(vars),
    stop: (vars) => deps.trpc.tab.stopOperation.mutate(vars),
    runningOperations: async () => {
      const operations = await deps.trpc.operations.listOperations.query();
      return new Set(operations.filter((o) => o.status === 'running').map((o) => o.id));
    },
    // A PostgreSQL draft.
    providerProfile: async (connectionId) => {
      const list = bindFor(deps.trpc, providerProfilesListQuery);
      const cached = (await list.prefetch())?.find((row) => row.id === connectionId);
      if (cached) return cached;
      // A list read before the profile was made (another window, a slow push) does not hold it:
      // read the list again once before the run calls the connection unavailable.
      await list.invalidate();
      return (await list.prefetch())?.find((row) => row.id === connectionId);
    },
    // The Explain menu's choice of the connection; none when the read fails.
    explainChoice: async (connectionId) => {
      try {
        return (
          (await bindFor(deps.trpc, providerStateQuery).prefetch(connectionId))?.explain ?? null
        );
      } catch {
        return null;
      }
    },
    askPassword: (profile, refused) => askSessionPassword(deps, profile, refused),
    sqlOffsets: (tabId) => deps.editorBuffer.sqlOffsets(tabId),
    querySelection: (tabId) => deps.editorBuffer.querySelection(tabId),
    executeProvider: (vars) => deps.trpc.providerTabs.execute.mutate(vars),
    prepareWriteReview: (vars) => deps.trpc.providerTabs.prepareWriteReview.mutate(vars),
    executeScript: (vars) => deps.trpc.providerTabs.executeScript.mutate(vars),
    // A Redis console.
    executeRedis: (vars) => deps.trpc.redisTabs.execute.mutate(vars),
    prepareRedisReview: (vars) => deps.trpc.redisTabs.prepareWriteReview.mutate(vars),
    prepareScriptReview: (vars) => deps.trpc.providerTabs.prepareScriptReview.mutate(vars),
    markedRun: (tabId) => {
      const tab = bindFor(deps.trpc, tabGetQuery).peek(tabId);
      return tab?.type === 'provider-query' || tab?.type === 'redis'
        ? tab.execution?.operationId
        : undefined;
    },
    // The tip says once that Run took one statement of several.
    onCaretRun: (tabId) => {
      if ((deps.editorBuffer.sqlStatements(tabId)?.length ?? 0) >= 2) {
        deps.tips.show('run-statement');
      }
    }
  };
}

export const providerCommandsController = defineController((ctx) => {
  const lanes = createSaveLanes({
    setCode: (vars) => ctx.deps.trpc.tab.setCode.mutate(vars),
    setContent: (vars) => ctx.deps.trpc.tab.setContent.mutate(vars),
    setBuilderState: (vars) => ctx.deps.trpc.tab.setBuilderState.mutate(vars),
    setRequest: (vars) => ctx.deps.trpc.providerTabs.updateRequest.mutate(vars)
  });
  const consoleLane = createRedisConsoleLane({
    saveConsole: (vars) => ctx.deps.trpc.redisTabs.saveConsole.mutate(vars)
  });
  // One drain for the window's close path: the tabs' lanes and the Redis consoles' lane.
  ctx.onDispose(
    ctx.deps.pendingWrites.register(async () => {
      await Promise.all([lanes.flushAll(), consoleLane.flushAll()]);
    })
  );

  const pendingEdits = createPendingEdits();
  const runs = createRunSubmissions(runEnvFor(ctx.deps, lanes, pendingEdits, consoleLane));
  // A run that started before this window's root (a detach, a reattach, a reload) shows and
  // stops: seed the runs from the sidecar's operations list.
  void (async () => {
    try {
      const operations = await ctx.deps.trpc.operations.listOperations.query();
      for (const op of operations) {
        if (op.status === 'running' && op.kind === 'query' && op.tabId) {
          runs.adopt(op.tabId, op.id);
        }
      }
    } catch {
      // No list: the start events still feed the runs.
    }
  })();
  ctx.on(ctx.deps.events.queryExecuteStart, ({ tabId, operationId }) =>
    runs.started(tabId, operationId)
  );
  ctx.on(ctx.deps.events.queryExecuteComplete, ({ tabId, operationId }) =>
    runs.completed(tabId, operationId)
  );
  return { lanes, runs, pendingEdits, consoleLane };
});
