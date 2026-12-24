/**
 * What the result panel says when the query ran and matched nothing, and, after a collection scan,
 * what that means for whether zero is the query's fault or the data's (the `COLLSCAN` chip's
 * sentence). It does not restate the query (the editor is above), suggest an index (one exists only
 * after `.explain()`), or offer an Explain button (the toolbar has one).
 */
export function EmptyResult({
  planSummary,
  message = 'No documents matched this query.',
  hint
}: {
  /** `explainStats.planSummary` — `COLLSCAN` is the one value that changes what to say. */
  planSummary: string | undefined;
  /** An engine's own words; a SQL read says `No rows matched this query.`. */
  message?: string;
  hint?: string;
}): React.JSX.Element {
  const collscan = planSummary === 'COLLSCAN';
  return (
    <div className="flex justify-center items-center flex-1 p-8">
      <div className="max-w-sm text-center" data-testid="result-empty">
        <p className="text-12 m-0" style={{ color: 'var(--color-foreground-secondary)' }}>
          {message}
        </p>
        <p className="text-11 mt-1.5 m-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
          {hint ??
            (collscan
              ? 'No index was used, so every document was read. Edit the filter, or use Explain in the toolbar to see the plan.'
              : 'Edit the filter, or use Explain in the toolbar to see the plan.')}
        </p>
      </div>
    </div>
  );
}
