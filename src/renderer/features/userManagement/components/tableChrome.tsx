/**
 * The two tables' shared chrome: one header-cell recipe and one empty state.
 *
 * Two copies of a header class string is how one table's headings end up a different size from the
 * other's,
 * which is the drift `guides/tab-conventions.md` spends its first table describing.
 */

/**
 * A column heading, in the cluster monitor's table vocabulary: a capitalized word in the sans
 * family at the table's own `text-xs`. `clusterMonitor/slowQueries/slowQueriesCells.tsx` is the reference.
 *
 * A column heading names one value per row, which is the "Capitalized" row of
 * `guides/ui-guide.md`'s casing table. Every other table in the app draws its header this way.
 */
export const th = 'font-medium text-left px-3 py-1.5 select-none';

export function EmptyState({ label }: { label: string }) {
  return (
    <div
      className="flex items-center justify-center h-40 text-xs text-center px-6"
      style={{ color: 'var(--color-foreground-tertiary)' }}
    >
      {label}
    </div>
  );
}
