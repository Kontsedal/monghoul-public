/** Sets MongoDB's profiling level of the chosen database, with a confirm in protected scope. */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';
import { trpcMutation } from '@renderer/data/mutations';
import { adminProtection } from '@renderer/utils/writeProtection';
import type { createOperationKill } from '../kill/slowQueries.kill';
import { PROFILER_LEVELS } from '../slowQueries.helpers';

export function createProfilingLevel(
  ctx: Ctx,
  {
    connectionId,
    profilerDb,
    profilesSub,
    refetchStatus
  }: {
    connectionId: string;
    profilerDb: ReadSignal<string>;
    /** The saved profiles, which say what is write-protected. */
    profilesSub: ReturnType<typeof createOperationKill>['profilesSub'];
    /** Reads the database's profiling status again; it never rejects. */
    refetchStatus: () => void;
  }
) {
  /** No `errorPrefix`: the server's message names the missing privilege. */
  const setLevelMutation = trpcMutation(ctx, ctx.deps.trpc.monitoring.setProfilingLevel, {
    name: 'monitoring.setProfilingLevel',
    errorFallback: 'Unknown error',
    onSuccess: (_result, vars) => {
      ctx.deps.toast.success(
        `Profiling level set to ${PROFILER_LEVELS[vars.level]?.label ?? vars.level}`
      );
      refetchStatus();
    }
  });

  /** Protected scope asks first; a cancel keeps the server's level. */
  async function sendLevel(level: number): Promise<void> {
    const dbName = profilerDb.peek();
    if (profilesSub.data.peek() === undefined) await profilesSub.refetch().catch(() => {});
    const protection = adminProtection(
      profilesSub.data.peek()?.find((profile) => profile.id === connectionId),
      dbName
    );
    if (protection.bypass) {
      const confirmed = await ctx.deps.confirm.ask({
        title: 'Set Profiling Level',
        message: `Set the profiling level of "${dbName}" to ${
          PROFILER_LEVELS[level]?.label ?? level
        } anyway?`,
        confirmLabel: 'Set Anyway',
        ...protection.confirmProps
      });
      if (!confirmed) return;
    }
    setLevelMutation
      .run({
        connectionId,
        dbName,
        level,
        ...(protection.bypass ? { bypassWriteProtection: true } : {})
      })
      .catch(() => {});
  }

  return { setLevelPending: setLevelMutation.isPending, sendLevel };
}
