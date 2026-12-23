import {
  type CommandOwner,
  type CommandPort,
  createCommandPort
} from '@renderer/workspace/providers/commandPort';
import { createPendingEdits } from '@renderer/workspace/providers/pendingEdits';
import { runEnvFor } from '@renderer/workspace/providers/providerCommands.controller';
import { createRedisConsoleLane } from '@renderer/workspace/providers/redis/redisConsoleLane';
import { createRunSubmissions } from '@renderer/workspace/providers/runSubmissions';
import { createSaveLanes } from '@renderer/workspace/providers/saveLanes';

/**
 * A command port over a test's fake deps: real save lanes, sending through the fake's
 * `tab.setCode`, `tab.setContent` and `tab.setBuilderState`, and the real Run action over the
 * fake's `tab.execute`, `confirm`, `editorBuffer` and `toast`. A fake that has no such procedure
 * saves nothing and resolves.
 *
 * `deps` is a getter, so a deps literal can name itself (`commands: fakeCommands(() => deps)`).
 * The fake's `events`, when it has them, reach the runs as the root's do. The owner is built once,
 * on the first call, so every controller of the test shares it, as in one window.
 */
export function fakeCommands(deps: () => any): CommandPort {
  let owner: CommandOwner | null = null;
  const call = (path: 'setCode' | 'setContent' | 'setBuilderState', vars: unknown) =>
    Promise.resolve(deps()?.trpc?.tab?.[path]?.mutate?.(vars));
  const port = createCommandPort();
  port.install(() => {
    if (!owner) {
      const lanes = createSaveLanes({
        setCode: (vars) => call('setCode', vars),
        setContent: (vars) => call('setContent', vars),
        // A test's fake `providerTabs.updateRequest`, or a save that always lands.
        setRequest: async (vars) =>
          (await deps()?.trpc?.providerTabs?.updateRequest?.mutate?.(vars)) ?? {
            status: 'saved' as const,
            requestRevision: vars.expectedRequestRevision + 1
          },
        setBuilderState: (vars) => call('setBuilderState', vars)
      });
      const pendingEdits = createPendingEdits();
      // A test's fake `redisTabs.saveConsole`, or a save that always lands.
      const consoleLane = createRedisConsoleLane({
        saveConsole: async (vars) =>
          (await deps()?.trpc?.redisTabs?.saveConsole?.mutate?.(vars)) ?? {
            status: 'saved' as const,
            requestRevision: vars.expectedRequestRevision + 1
          }
      });
      const env = runEnvFor(deps(), lanes, pendingEdits, consoleLane);
      const runs = createRunSubmissions({
        ...env,
        // A controller test may never subscribe `tab.get` (the toolbar's record is handed down),
        // and a bound read then throws; such a test answers through its fake `tab.get`.
        record: (tabId) =>
          env.record(tabId).catch(async () => {
            const tab = await deps()?.trpc?.tab?.get?.query?.({ id: tabId });
            return tab?.type === 'query' || tab?.type === 'provider-query' || tab?.type === 'redis'
              ? tab
              : null;
          }),
        // The same for a draft's profile summary.
        providerProfile: (connectionId) =>
          env.providerProfile(connectionId).catch(async () => {
            const rows = await deps()?.trpc?.providerProfiles?.list?.query?.();
            return (rows ?? []).find((row: { id: string }) => row.id === connectionId);
          })
      });
      // The root's command owner feeds the runs these two events; so does the fake.
      const events = deps()?.events;
      events?.queryExecuteStart?.on?.(({ tabId, operationId }: any) =>
        runs.started(tabId, operationId)
      );
      events?.queryExecuteComplete?.on?.(({ tabId, operationId }: any) =>
        runs.completed(tabId, operationId)
      );
      owner = { lanes, runs, pendingEdits, consoleLane };
    }
    return owner;
  });
  return port;
}
