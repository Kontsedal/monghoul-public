/**
 * Browse's describe in the background: one
 * describe of an object at a time, and none while the stored Browse part is recent. A burst of
 * Browses, or of Enters in Ctrl+K, then sends one describe and does not queue the tree's and the
 * details window's catalog reads behind more.
 */

/** A stored Browse part younger than this is not described again by a Browse. */
export const RECENT_DESCRIBE_MS = 60_000;

/** Starts `describe` for `key` unless one runs for it or the stored part is recent. */
export type BackgroundDescribe = (
  key: string,
  describedAt: number | null,
  describe: () => Promise<unknown>
) => void;

export function createBackgroundDescribe(now: () => number = Date.now): BackgroundDescribe {
  const running = new Set<string>();
  return (key, describedAt, describe) => {
    if (running.has(key)) return;
    if (describedAt !== null && now() - describedAt < RECENT_DESCRIBE_MS) return;
    running.add(key);
    void describe()
      .catch(() => {})
      .finally(() => running.delete(key));
  };
}
