/**
 * The colour roles in the plan view, drawn through the real explain bridge over the real
 * controller: each role lands on the cell, the name, the readout value, the verdict, the panel,
 * the Time view's bars and the legend the mapping says, and a filter turns them off. happy-dom
 * computes no colour, so the tests read the role each element carries.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { stepColorsOf } from '@renderer/results/views/explainView/planModel/planColor';
import {
  planReadout,
  tableNodesOf
} from '@renderer/results/views/explainView/planModel/planFormat';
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

/** The model's own colour roles, the source the view must follow. */
const colorsOf = (name: string) => {
  const model = capturedModel(name);
  return stepColorsOf(tableNodesOf(model), planFindingsOf(model), null, 'time');
};

const row = (id: string) => document.querySelector(`[data-plan-node="${id}"]`) as HTMLElement;

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

describe('the table', () => {
  it("draws a hot step's own number in the heat tone, and no other", async () => {
    await renderCapture('pg18-hashbatches');
    const colors = colorsOf('pg18-hashbatches');
    const hot = [...colors].filter(([, c]) => c.heat === 'hot').map(([id]) => id);
    expect(hot.length).toBeGreaterThan(0);
    const toned = [...document.querySelectorAll('[data-tone="hot"]')].map(
      (el) => (el.closest('[data-plan-node]') as HTMLElement).dataset['planNode']
    );
    expect(toned.sort()).toEqual(hot.sort());
  });

  it('tints the name of a step a full-scan or spill rule warned about, beside its mark', async () => {
    // Find a capture whose rules tint a name, so the test follows the rules, not a guess.
    const names = ['pg18-sortspill', 'pg15-sortspill', 'pg17-filtered-timing-off', 'pg18-nestloop'];
    const name = names.find((n) => [...colorsOf(n).values()].some((c) => c.name === 'bad'));
    expect(name).toBeDefined();
    await renderCapture(name as string);
    const bad = [...colorsOf(name as string)].filter(([, c]) => c.name === 'bad');
    for (const [id] of bad) {
      expect(within(row(id)).getAllByText(/./, { selector: '[data-tone="bad"]' }).length).toBe(1);
      expect(within(row(id)).getByTestId(`plan-mark-${id}`)).toBeInTheDocument();
    }
  });

  it('draws no mark for a good sign in its row: the index is green, and a screen reader hears it', async () => {
    const captures = [
      'pg18-nestloop',
      'pg15-nestloop',
      'pg18-cte',
      'pg18-parallel',
      'pg18-hashbatches'
    ];
    const name = captures.find((n) =>
      planFindingsOf(capturedModel(n)).some((f) => f.type === 'success' && f.nodeId)
    );
    expect(name).toBeDefined();
    await renderCapture(name as string);
    const good = planFindingsOf(capturedModel(name as string)).find(
      (f) => f.type === 'success' && f.nodeId
    );
    const id = good?.nodeId ?? '';
    expect(screen.queryByTestId(`plan-mark-${id}`)).toBeNull();
    expect(within(row(id)).getByText(`Good sign: ${good?.title}`)).toHaveClass('sr-only');
    // The index name is not green; the access chip's check says the index read.
    expect(row(id).querySelector('[data-tone="good"]')).toBeNull();
  });

  it('turns the roles off on a row the filter does not match', async () => {
    await renderCapture('pg18-hashbatches');
    fireEvent.keyDown(screen.getByRole('treegrid', { name: 'Plan' }), { key: '/' });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter the plan'), {
        target: { value: 'no step is named so' }
      });
    });
    const dimmed = document.querySelector('[data-dimmed="true"]') as HTMLElement;
    expect(dimmed.style.getPropertyValue('--plan-hot-text')).toBe('var(--color-foreground)');
    expect(dimmed.style.getPropertyValue('--plan-bad')).toBe('var(--color-foreground)');
    expect(dimmed.style.getPropertyValue('--plan-bar')).not.toBe('');
  });
});

describe('the verdict and the readout', () => {
  it('says a problem in the bad tone, and keeps "No problem found" in the text colour', async () => {
    await renderCapture('pg18-sortspill');
    const findings = planFindingsOf(capturedModel('pg18-sortspill'));
    const warned = findings.some((f) => f.type === 'warning');
    const verdict = screen.getByTestId('plan-verdict');
    expect(verdict.dataset['tone']).toBe(warned ? 'bad' : undefined);
  });

  it('leaves every readout value neutral when no rule is about it', async () => {
    await renderCapture('pg18-hashbatches');
    const readout = screen.getByTestId('plan-readout');
    expect(planReadout(capturedModel('pg18-hashbatches')).length).toBeGreaterThan(0);
    expect(readout.querySelectorAll('[data-tone]')).toHaveLength(0);
  });
});

describe('the step panel and the legend', () => {
  it("draws the panel's share bar and the names, and the legend draws one row per role", async () => {
    await renderCapture('pg18-hashbatches');
    const scan = tableNodesOf(capturedModel('pg18-hashbatches')).find((n) => n.relation);
    fireEvent.click(row(scan?.id ?? ''));
    expect(screen.getByTestId('plan-panel-ids')).toHaveTextContent(scan?.relation ?? '?');
    fireEvent.click(screen.getByRole('button', { name: 'How to read this plan' }));
    const box = screen.getByTestId('plan-legend-box');
    const roles = [...box.querySelectorAll('[data-role]')].map((el) =>
      el.getAttribute('data-role')
    );
    expect(roles).toEqual(['heat', 'bad', 'name']);
    // The tree is how rows flow, not an order of running. In a nested loop the deeper index scan
    // needs a row of the outer scan first.
    expect(box).toHaveTextContent(
      'A step reads rows from the steps under it. The engine can go back and forth between them.'
    );
    expect(box).not.toHaveTextContent(/runs first/);
  });
});

describe('the Time view', () => {
  it('draws an axis, and a bar the heat of its own share', async () => {
    await renderCapture('pg18-hashbatches');
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Time' }));
    });
    const axis = screen.getByTestId('plan-time-axis');
    expect(axis.textContent).toMatch(/^0.* ms$/);
    const colors = colorsOf('pg18-hashbatches');
    for (const [id, c] of colors) {
      const bar = screen.queryByTestId(`plan-time-bar-${id}`);
      if (!bar) continue;
      expect(bar.dataset['heat']).toBe(c.heat === 'cool' ? undefined : c.heat);
    }
  });
});
