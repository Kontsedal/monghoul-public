/**
 * A copy of `items` with the item at `from` moved to `to`, as dnd-kit's `arrayMove` does. The
 * logic layer reorders lists with it and imports nothing of dnd-kit.
 */
export function arrayMove<T>(items: readonly T[], from: number, to: number): T[] {
  const next = items.slice();
  next.splice(to < 0 ? next.length + to : to, 0, next.splice(from, 1)[0] as T);
  return next;
}
