/**
 * The verdict line, drawn through the real explain bridge: with no warning it names the step with
 * the most time, the name selects that step, and the control says in one count what it opens.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { planFindingsOf } from '@renderer/results/views/explainView/planModel/planStrip';
import { capturedModel, capturedPlan, documentOf } from '@tests/helpers/client/planFixtures';
import { useSession } from '@tests/helpers/client/useSession';

function Harness({ data }: { data: Record<string, unknown> }) {
  const api = useSession(explainViewController, undefined);
  return <AdvancedExplainView api={api} data={data} />;
}

async function renderCapture(name: string) {
  const harness = testHarness();
  render(<Harness data={documentOf(capturedPlan(name))} />, { wrapper: harness.wrapper });
  await act(async () => {});
}

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

const CAPTURES = [
  'pg18-hashbatches',
  'pg18-nestloop',
  'pg18-cte',
  'pg18-parallel',
  'pg18-sortspill'
];

describe('the verdict line', () => {
  it('names the step with the most time, and its name opens that step', async () => {
    const name = CAPTURES.find(
      (each) => !planFindingsOf(capturedModel(each)).some((f) => f.type === 'warning')
    );
    expect(name).toBeDefined();
    await renderCapture(name as string);
    const line = screen.getByTestId('plan-verdict').closest('li') as HTMLElement;
    expect(within(line).getByTestId('plan-verdict')).toHaveTextContent('No problem found.');
    const most = within(line).getByTestId('plan-most');
    expect(most.textContent).toMatch(/^Most time: .+, [\d.,]+ ms, \d+%\.$/);
    // The most-time sentence first, the clean answer last.
    expect(line.textContent?.indexOf('Most time')).toBeLessThan(
      line.textContent?.indexOf('No problem found.') ?? -1
    );
    // The step's name is in the text colour, never the primary green, with a solid underline in the
    // secondary colour, not dotted.
    const link = within(line).getByTestId('plan-most-step').className;
    expect(link).not.toMatch(/decoration-dotted|text-primary/);
    expect(link).toMatch(/text-foreground/);
    expect(link).toMatch(/underline/);
    await act(async () => {
      fireEvent.click(within(line).getByTestId('plan-most-step'));
    });
    const panel = screen.getByTestId('plan-node-panel');
    // The name is the step's kind with its table: the panel's heading starts with the kind.
    const kind = (within(line).getByTestId('plan-most-step').textContent ?? '').split(' on ')[0];
    expect(
      within(panel)
        .getByRole('heading')
        .textContent?.startsWith(kind ?? '?')
    ).toBe(true);
  });

  it('puts a problem first, and its control says what it opens in one count', async () => {
    const name = CAPTURES.find((each) =>
      planFindingsOf(capturedModel(each)).some((f) => f.type === 'warning')
    );
    expect(name).toBeDefined();
    await renderCapture(name as string);
    expect(screen.getByTestId('plan-verdict').textContent).toMatch(/^\d+ problems?$/);
    expect(screen.queryByTestId('plan-most')).toBeNull();
    const control = screen.queryByTestId('plan-findings-more');
    if (control) {
      expect(control.textContent).toMatch(
        /^(\d+ (more )?(problems?|notes?|good signs?))( and .+)?$/
      );
      expect(document.body.textContent).not.toMatch(/\d+ notes?\s*\d+ more/);
    }
  });
});
