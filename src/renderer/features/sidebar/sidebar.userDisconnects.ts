/**
 * The connections the user disconnected in this window. The palette's Refresh all open connections
 * would otherwise reconnect them, because an idle SQL or Redis client also reports `offline` after
 * a minute. A successful Disconnect adds the connection; a successful connect, or a status turning
 * `online` (a level's listing connected), removes it. The menu's Refresh All and Shift+F5 ignore
 * it: the user pointed at the connection.
 */
import type { Ctx, ReadSignal } from '@kontsedal/olas-core';

export interface UserDisconnects {
  /** The user's Disconnect of the connection succeeded. */
  add(connectionId: string): void;
  /** A connect of the connection succeeded. */
  remove(connectionId: string): void;
  /** Whether the user disconnected the connection and it did not connect since. */
  has(connectionId: string): boolean;
}

export function createUserDisconnects(
  ctx: Ctx,
  statuses: ReadSignal<Readonly<Record<string, string | undefined>>>
): UserDisconnects {
  /**
   * Each disconnected connection, and whether its status was seen not `online` since. The
   * status can still say `online` when the Disconnect answers, before its change arrives: only
   * an `online` after a status that was not removes it.
   */
  const disconnected = new Map<string, { seenOffline: boolean }>();
  ctx.effect(() => {
    const now = statuses.value;
    for (const [connectionId, state] of disconnected) {
      if (now[connectionId] !== 'online') state.seenOffline = true;
      else if (state.seenOffline) disconnected.delete(connectionId);
    }
  });
  return {
    add(connectionId) {
      disconnected.set(connectionId, {
        seenOffline: statuses.peek()[connectionId] !== 'online'
      });
    },
    remove(connectionId) {
      disconnected.delete(connectionId);
    },
    has: (connectionId) => disconnected.has(connectionId)
  };
}
