/**
 * The Explain view: the plan section of every engine's plan, and a line for a document that is no
 * plan. The section itself is under test in `planSection.client.test.tsx` and
 * `explainView.bridge.client.test.tsx`; here it is a probe.
 */
import type { ExplainViewController } from '@renderer/results/views/explainView/explainView.types';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ planSections: [] as unknown[] }));

vi.mock('@renderer/results/views/explainView/components/planSection', () => ({
  PlanSection: ({ plan }: { plan: unknown }) => {
    mocks.planSections.push(plan);
    return <div data-testid="plan-section" />;
  }
}));

import { ExplainViewView } from '@renderer/results/views/explainView/explainView.view';

describe('ExplainViewView', () => {
  it('draws the plan section of the controller', () => {
    const plan = { marker: true } as unknown as NonNullable<ExplainViewController['plan']>;
    render(<ExplainViewView controller={{ plan }} />);
    expect(mocks.planSections).toEqual([plan]);
  });

  it('says a document holds no plan, and points at the Raw view', () => {
    render(<ExplainViewView controller={{ plan: null }} />);
    expect(screen.getByTestId('explain-view')).toHaveTextContent(
      "This result holds no plan this view can read. The Raw view shows the server's answer."
    );
    expect(screen.queryByTestId('plan-section')).toBeNull();
  });
});
