import type { ExplainViewController } from '@renderer/results/views/explainView/explainView.types';
import { memo } from 'react';
import { PlanSection } from './components/planSection';

/**
 * The Explain view: the plan section of every engine's plan, MongoDB's included. A
 * document that is no plan of any engine says so, and the Raw view still shows it.
 */
export const ExplainViewView = memo(function ExplainViewView({
  controller
}: {
  controller: ExplainViewController;
}) {
  if (controller.plan) return <PlanSection plan={controller.plan} />;
  return (
    <section
      className="h-full flex items-center justify-center p-4"
      aria-label="Query execution plan"
      data-testid="explain-view"
    >
      <p
        className="text-11 max-w-sm text-center"
        style={{ color: 'var(--color-foreground-tertiary)' }}
      >
        This result holds no plan this view can read. The Raw view shows the server's answer.
      </p>
    </section>
  );
});
