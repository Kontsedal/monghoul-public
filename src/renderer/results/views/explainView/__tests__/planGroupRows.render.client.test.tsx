/**
 * The group row of repeated partitions in the table: closed at first, opened by its chevron or by
 * a filter's match, and its panel lists its members.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import { documentOf, planResult } from '@tests/helpers/client/planFixtures';
import { useSession } from '@tests/helpers/client/useSession';

function Harness({ data }: { data: Record<string, unknown> }) {
  const api = useSession(explainViewController, undefined);
  return <AdvancedExplainView api={api} data={data} />;
}

const scan = (i: number, ms: number) => ({
  'Node Type': 'Seq Scan',
  'Relation Name': `events_p${String(i).padStart(2, '0')}`,
  Schema: 'analytics',
  'Actual Total Time': ms,
  'Actual Rows': ms > 1 ? 100 : 0,
  'Actual Loops': 1,
  'Total Cost': 10,
  'Plan Rows': 10
});

async function renderLarge() {
  const text = JSON.stringify([
    {
      Plan: {
        'Node Type': 'Append',
        'Actual Total Time': 61,
        'Actual Rows': 200,
        'Actual Loops': 1,
        'Total Cost': 100,
        'Plan Rows': 100,
        Plans: Array.from({ length: 8 }, (_, i) => scan(i + 1, i < 2 ? 30 : 0.01))
      },
      'Execution Time': 61
    }
  ]);
  const plan = readPostgresqlPlan(planResult(text));
  if (!plan) throw new Error('no plan');
  const harness = testHarness();
  render(<Harness data={documentOf(plan)} />, { wrapper: harness.wrapper });
  await act(async () => {});
}

const rowNames = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.textContent ?? '');

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

describe('a group row', () => {
  it('folds the six idle partitions into one closed row after the two busy ones', async () => {
    await renderLarge();
    const names = rowNames();
    expect(names.some((name) => /6 partitions of analytics\.events/.test(name))).toBe(true);
    expect(names.some((name) => /events_p01/.test(name))).toBe(true);
    expect(names.some((name) => /events_p05/.test(name))).toBe(false);
  });

  it('opens to its members by its chevron', async () => {
    await renderLarge();
    const group = within(screen.getByRole('treegrid'))
      .getByText(/6 partitions of analytics\.events/)
      .closest('[role="row"]');
    await act(async () => {
      fireEvent.click(within(group as HTMLElement).getByTestId(/^plan-toggle-group:/));
    });
    expect(rowNames().some((name) => /events_p05/.test(name))).toBe(true);
  });

  it('opens when a filter matches a member', async () => {
    await renderLarge();
    await act(async () => {
      fireEvent.keyDown(screen.getByRole('treegrid', { name: 'Plan' }), { key: '/' });
    });
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter the plan'), { target: { value: 'p05' } });
    });
    expect(rowNames().some((name) => /events_p05/.test(name))).toBe(true);
  });

  it("lists its members with their numbers in its panel, and a member's name selects it", async () => {
    await renderLarge();
    const group = within(screen.getByRole('treegrid'))
      .getByText(/6 partitions of analytics\.events/)
      .closest('[role="row"]');
    await act(async () => {
      fireEvent.click(group as HTMLElement);
    });
    const panel = screen.getByTestId('plan-node-panel');
    const members = within(panel).getByTestId('plan-group-members');
    // A summary line, then the members that returned rows; the ones with no rows wait behind one
    // closed section.
    const summary = within(panel).getByTestId('plan-group-summary');
    expect(summary.textContent).toMatch(/^6 partitions · [\d.,]+ ms · [\d,]+ rows$/);
    // The summary comes first, under the head, and the number grid keeps only what it does not say.
    const grid = within(panel).queryByTestId('plan-node-metrics');
    if (grid) {
      expect(summary.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(grid.textContent).not.toMatch(/Self time|Rows read|^Rows/);
    }
    const empty = within(members).queryByTestId('plan-group-empty');
    if (empty) expect(empty.querySelector('svg')).not.toBeNull();
    if (empty) {
      await act(async () => {
        fireEvent.click(empty);
      });
    }
    expect(within(members).getAllByRole('listitem')).toHaveLength(6);
    await act(async () => {
      fireEvent.click(within(members).getByText(/events_p05$/));
    });
    const selected = screen
      .getAllByRole('row')
      .find((row) => row.getAttribute('aria-selected') === 'true');
    expect(selected?.textContent).toMatch(/events_p05/);
  });
});
