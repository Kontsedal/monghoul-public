import { ErrorBoundary } from '@renderer/components/errorBoundary';
import type { ExplainViewApi } from '@renderer/results/views/explainView/explainView.controller';
import type { ExplainViewProps } from '@renderer/results/views/explainView/explainView.types';
import { MdWarning } from 'react-icons/md';
import { useExplainViewBridge } from './explainView.bridge';
import { ExplainViewView } from './explainView.view';

// Inline fallback — small and in-panel, unlike the full-screen default, so the
// Result pane stays usable (user can switch views) if the explain data is
// malformed enough to throw during render. It takes the result viewer's empty-state shape
// (`emptyResult.tsx`): two centred lines and no box, and the warning colour only on the mark.
const ExplainFallback = () => (
  <div className="h-full flex items-center justify-center p-4" role="alert" aria-live="polite">
    <div className="max-w-sm text-center">
      <p
        className="text-12 m-0 flex items-center justify-center gap-1.5"
        style={{ color: 'var(--color-foreground-secondary)' }}
      >
        <MdWarning
          size={14}
          aria-hidden
          className="shrink-0"
          style={{ color: 'var(--color-warning)' }}
        />
        The plan view could not draw this plan.
      </p>
      <p className="text-11 mt-1.5 m-0" style={{ color: 'var(--color-foreground-tertiary)' }}>
        The Raw view shows the server's answer.
      </p>
    </div>
  </div>
);

/**
 * ATTACH, not construct: the controller is a member of `resultViewerController`'s `views`
 * collection, keyed by view type and sourced off `currentView`, so it is built when the explain
 * view is selected and disposed when it is left. That matters more here than for the other three:
 * the member owns a `ctx.collection` of per-`$lookup`-target index subscriptions, and leaving the
 * view is what RELEASES them.
 */
const InnerView = ({ api, ...props }: { api: ExplainViewApi | null } & ExplainViewProps) => {
  // `null` before the member enters the collection: while the controller's chunk loads on the
  // first Explain view (`lazyModule.ts`), else only for the frame the hub renders this in.
  if (api === null) return null;
  return <ExplainViewBound api={api} {...props} />;
};

/** Split out so the bridge's hooks are never called conditionally. */
function ExplainViewBound({ api, ...props }: { api: ExplainViewApi } & ExplainViewProps) {
  const controller = useExplainViewBridge(api, props);
  return <ExplainViewView controller={controller} />;
}

export type { ExplainViewApi };

export const AdvancedExplainView = (props: { api: ExplainViewApi | null } & ExplainViewProps) => (
  <ErrorBoundary fallback={<ExplainFallback />}>
    <InnerView {...props} />
  </ErrorBoundary>
);
