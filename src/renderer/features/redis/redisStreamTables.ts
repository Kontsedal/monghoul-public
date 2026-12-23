/** The two tables below a stream's entries in the inspector: its groups and its consumers. */
import { type Ctx, computed, type ReadSignal } from '@kontsedal/olas-core';
import type { RedisInspectorState } from './inspector/redisBrowser.inspector';
import { createRedisTable } from './redisTable';

export function createRedisStreamTables(
  ctx: Ctx,
  { tabId, state }: { tabId: string; state: ReadSignal<RedisInspectorState | null> }
) {
  /** A stream's groups or consumers table, keyed by the key and the table's name. */
  const streamTable = (name: 'groups' | 'consumers') =>
    createRedisTable(ctx, {
      tabId,
      payload: computed(() => {
        const current = state.value;
        const value = current?.answer === 'ok' ? current.value : undefined;
        return value?.shape === 'table' || value?.shape === 'reply'
          ? (value.extra?.[name] ?? null)
          : null;
      }),
      resultKey: computed(() => {
        const current = state.value;
        return current?.answer === 'ok' ? `${current.base64}:${name}` : null;
      })
    });
  const inspectorGroups = streamTable('groups');
  const inspectorConsumers = streamTable('consumers');
  return { inspectorGroups, inspectorConsumers };
}
