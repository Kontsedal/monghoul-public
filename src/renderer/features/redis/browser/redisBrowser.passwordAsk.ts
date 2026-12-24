/**
 * The key browser's password prompt: a profile that saves no password asks once for the tab's
 * reads and writes, then the read runs again.
 */
import type { Ctx } from '@kontsedal/olas-core';
import { catalogErrorCode } from '@renderer/data/queries/catalog/postgresqlCatalog';
import { askSessionPassword } from '@renderer/workspace/providers/sessionPassword';

type ProfileRow = Parameters<typeof askSessionPassword>[1];

export interface RedisPasswordAsk {
  /** One password prompt for the tab's reads; true when the user gave one. */
  askPassword(): Promise<boolean>;
  /**
   * A read of the server, after the password when the profile saves none: it asks once, then
   * reads again, as the scan does. A pin's Open after a restart reads with no
   * scan first.
   */
  withPassword<T>(read: () => Promise<T>): Promise<T>;
}

export function createRedisPasswordAsk(
  ctx: Ctx,
  row: () => ProfileRow | undefined
): RedisPasswordAsk {
  /** One password prompt for the tab's reads. */
  let asking: Promise<boolean> | null = null;
  function askPassword(): Promise<boolean> {
    asking ??= (async () => {
      try {
        const found = row();
        return found ? await askSessionPassword(ctx.deps, found) : false;
      } finally {
        asking = null;
      }
    })();
    return asking;
  }
  async function withPassword<T>(read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (catalogErrorCode(error) === 'PASSWORD_REQUIRED' && (await askPassword())) {
        return read();
      }
      throw error;
    }
  }
  return { askPassword, withPassword };
}
