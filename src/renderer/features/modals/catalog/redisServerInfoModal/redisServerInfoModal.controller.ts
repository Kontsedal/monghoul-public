/**
 * A Redis server's information window: the INFO
 * sections the connection's user may read, read once when the window opens and again on Refresh.
 *
 * The read is keyed by the profile and its revision, so an answer from before an edit never shows.
 * A profile that saves no password asks for it once, then reads again; Refresh asks again, as the
 * SQL details windows do (`catalogDetails.controller.ts`). The read opens the profile's connection
 * when it is not open, so the menu row says "Connects first" on an offline root.
 */
import { computed, createQuery, defineController, signal } from '@kontsedal/olas-core';
import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { redisServerInfoQuery } from '@renderer/data/queries/catalog/redisCatalog';
import { providerProfilesListQuery } from '@renderer/data/queries/connections/providerProfiles';
import { askSessionPassword } from '@renderer/workspace/providers/sessionPassword';
import type { RedisServerInfo } from '@shared/providers/redis/redisCatalog';

export interface RedisServerInfoModalProps {
  connectionId: string;
  connectionName: string;
  /** From the modal system's context. */
  modalId: string;
}

/** Why the information is not there. */
export interface RedisServerInfoProblem {
  kind: 'password' | 'error' | 'connection';
  message: string;
}

/**
 * The note above the sections: every section refused says the user may not run INFO; some refused
 * names them; null when the user read every section.
 */
export function deniedNote(info: RedisServerInfo): string | null {
  if (info.denied.length === 0) return null;
  if (info.sections.length === 0 && info.failed.length === 0) {
    return 'The connection’s user may not run INFO. Ask the server’s admin to allow INFO for this user.';
  }
  const names = info.denied.map((name) => name.charAt(0).toUpperCase() + name.slice(1));
  return `The connection’s user may not read: ${names.join(', ')}.`;
}

export const redisServerInfoModalController = defineController(
  (ctx, props: RedisServerInfoModalProps) => {
    const { connectionId } = props;
    const summaries = createQuery(ctx, providerProfilesListQuery, { key: () => [] });
    const profile = computed(() =>
      (summaries.data.value ?? []).find((row) => row.id === connectionId)
    );
    const sub = createQuery(ctx, redisServerInfoQuery, {
      key: () => [connectionId, profile.value?.configRevision ?? 0] as [string, number],
      enabled: () => profile.value !== undefined
    });

    const problem = computed<RedisServerInfoProblem | null>(() => {
      if (summaries.data.value !== undefined && profile.value === undefined) {
        return { kind: 'connection', message: 'It was deleted. Close this window.' };
      }
      const error = sub.error.value;
      if (error === undefined) return null;
      const message = error instanceof Error ? error.message : String(error);
      if (catalogErrorCode(error) === 'PASSWORD_REQUIRED') {
        return { kind: 'password', message: 'The connection does not save its password.' };
      }
      return { kind: 'error', message };
    });

    /** Asks for the password, then reads again when the user gave one. */
    async function askAndRead(): Promise<void> {
      const shown = profile.peek();
      if (shown && (await askSessionPassword(ctx.deps, shown))) void sub.refetch().catch(() => {});
    }
    // The first read that needs a password asks once by itself.
    const asked = signal(false);
    ctx.effect(() => {
      if (problem.value?.kind !== 'password' || asked.peek()) return;
      asked.set(true);
      void askAndRead();
    });

    return {
      connectionName: props.connectionName,
      info: computed(() => sub.data.value),
      problem,
      loading: sub.isLoading,
      refreshing: sub.isFetching,
      /** Refresh and Retry: the server is asked again, after the password when it needs one. */
      refresh(): void {
        if (problem.peek()?.kind === 'password') void askAndRead();
        else void sub.refetch().catch(() => {});
      },
      close: () => ctx.deps.modals.close(props.modalId)
    };
  }
);
