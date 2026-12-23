/**
 * The SQL plan section, drawn through the real explain bridge over the real controller under a
 * real root: the tree-table's roles and keyboard, the node panel, the filter, the findings strip
 * and the width tiers. happy-dom computes no layout, so a tier is set by giving the plan box a
 * width; `bun run layout:check` measures the real geometry.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

import {
  type Column,
  gridColumnsOf,
  groupOf,
  headerOf
} from '@renderer/results/views/explainView/components/planGridCells';
import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import type { PlanHistoryView } from '@renderer/results/views/explainView/explainView.types';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { sqliteExplainDocument } from '@renderer/results/views/explainView/planModel/explainView.sqlite';
import { postgresqlPlanModel } from '@shared/providers/plan/planModel.postgresql';
import { capturedPlan, documentOf } from '@tests/helpers/client/planFixtures';
import { useSession } from '@tests/helpers/client/useSession';

function Harness({ data, history }: { data: Record<string, unknown>; history?: PlanHistoryView }) {
  const api = useSession(explainViewController, undefined);
  return (
    <AdvancedExplainView api={api} data={data} {...(history ? { planHistory: history } : {})} />
  );
}

/** A hash join over a Seq Scan and a Hash of a Seq Scan, as PostgreSQL 18 measured it. */
const JOIN = documentOf(capturedPlan('pg18-hashbatches'));

/** Gives every box the width `px`: the plan box's measure picks its tier from it. */
function boxWidth(px: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: px,
    height: 600,
    top: 0,
    left: 0,
    right: px,
    bottom: 600,
    x: 0,
    y: 0,
    toJSON: () => ({})
  } as DOMRect);
}

async function renderPlan(data: Record<string, unknown> = JOIN, history?: PlanHistoryView) {
  const harness = testHarness();
  const view = render(<Harness data={data} {...(history ? { history } : {})} />, {
    wrapper: harness.wrapper
  });
  await act(async () => {});
  return view;
}

const grid = () => screen.getByRole('treegrid', { name: 'Plan' });
const bodyRows = () =>
  within(grid())
    .getAllByRole('row')
    .filter((row) => row.hasAttribute('aria-level'));
const press = async (key: string) => {
  await act(async () => {
    fireEvent.keyDown(grid(), { key });
  });
};
/** The filter has no row at rest: `/` on the grid opens it. */
const openFilter = async (): Promise<HTMLElement> => {
  await press('/');
  return screen.getByLabelText('Filter the plan');
};

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: () => {}, error: () => {}, info: () => {}, warning: () => {} });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the plan section', () => {
  it('draws a treegrid of the nodes with their levels and open state, and no grade pill', async () => {
    await renderPlan();
    const rows = bodyRows();
    expect(
      rows.map((row) => [row.getAttribute('aria-level'), row.getAttribute('aria-expanded')])
    ).toEqual([
      ['1', 'true'],
      ['2', null],
      ['2', 'true'],
      ['3', null]
    ]);
    expect(rows.every((row) => row.getAttribute('aria-selected') === 'false')).toBe(true);
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    // No What it does column; Total after Self time in a wide table.
    expect(headers).toEqual(['Step', 'Self time, ms', 'Total, ms', 'Share', 'Rows', 'Est. rows']);
    expect(screen.queryByTestId('explain-grade')).toBeNull();
    // The mode in a few quiet words, with the full sentence as its title.
    expect(screen.getByTestId('plan-mode')).toHaveTextContent(/^Analyze with buffers/);
    expect(screen.getByTestId('plan-mode').getAttribute('title')).toMatch(
      /^Analyze with buffers\. The query ran/
    );
    expect(screen.getByTestId('plan-readout').textContent).toMatch(
      /^Execution.+ms.*Rows59,999.*Planning.*Buffers/
    );
    // No line under a label or a heading: the tips open on hover and focus.
    for (const tip of within(screen.getByTestId('plan-readout')).getAllByRole('button')) {
      expect(tip.className).not.toMatch(/underline/);
    }
  });

  it('moves with the arrows, opens the panel with Enter and closes it with Escape', async () => {
    await renderPlan();
    await press('ArrowDown');
    expect(bodyRows()[0]).toHaveAttribute('aria-selected', 'true');
    expect(grid().getAttribute('aria-activedescendant')).toBe(bodyRows()[0]!.id);
    await press('ArrowDown');
    await press('Enter');
    const panel = screen.getByTestId('plan-node-panel');
    expect(within(panel).getByText('Seq Scan')).toBeInTheDocument();
    expect(within(panel).getByText('Self time')).toBeInTheDocument();
    await press('Escape');
    expect(screen.queryByTestId('plan-node-panel')).toBeNull();
    await press('End');
    expect(bodyRows()[3]).toHaveAttribute('aria-selected', 'true');
    await press('Home');
    expect(bodyRows()[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('closes a row with ArrowLeft and opens it with ArrowRight, and the chevron does the same', async () => {
    await renderPlan();
    await press('ArrowDown');
    await press('ArrowLeft');
    expect(bodyRows()).toHaveLength(1);
    expect(bodyRows()[0]).toHaveAttribute('aria-expanded', 'false');
    expect(bodyRows()[0]).toHaveTextContent('3 steps under it');
    await press('ArrowRight');
    expect(bodyRows()).toHaveLength(4);
    fireEvent.click(screen.getByTestId('plan-toggle-0.1'));
    expect(bodyRows()).toHaveLength(3);
  });

  it('a click selects the row and opens its panel with the metrics and the conditions', async () => {
    await renderPlan();
    fireEvent.click(bodyRows()[0]!);
    expect(bodyRows()[0]).toHaveAttribute('aria-selected', 'true');
    const panel = screen.getByTestId('plan-node-panel');
    expect(panel).toHaveTextContent('Hash Join');
    expect(panel).toHaveTextContent('inner join');
    expect(panel).toHaveTextContent('Join condition((b.id + 1) = b2.id)');
  });

  it('a filter dims the rows that do not match, and / opens it again after Escape', async () => {
    await renderPlan();
    const filter = await openFilter();
    expect(document.activeElement).toBe(filter);
    fireEvent.change(filter, { target: { value: 'Hash Join' } });
    expect(bodyRows().map((row) => row.getAttribute('data-dimmed') === 'true')).toEqual([
      false,
      true,
      true,
      true
    ]);
    await act(async () => {
      fireEvent.keyDown(filter, { key: 'Escape' });
    });
    expect(bodyRows().some((row) => row.getAttribute('data-dimmed') === 'true')).toBe(false);
    // Escape clears and closes it, and the focus goes back to the grid that opened it.
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
    expect(document.activeElement).toBe(grid());
    const again = await openFilter();
    expect(document.activeElement).toBe(again);
  });

  it('has no filter row at rest, and no Filter steps button on a plan of under 8 steps', async () => {
    await renderPlan();
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Filter steps' })).toBeNull();
  });

  it('offers Filter steps on a plan of 8 steps or more: opens it, shows it on, and Escape returns to it', async () => {
    // PostgreSQL 18's CTE plan: 11 steps.
    await renderPlan(documentOf(capturedPlan('pg18-cte')));
    const button = screen.getByRole('button', { name: 'Filter steps' });
    expect(button).toHaveAttribute('title', 'Filter steps (/)');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    await act(async () => {
      fireEvent.click(button);
    });
    const filter = screen.getByLabelText('Filter the plan');
    expect(document.activeElement).toBe(filter);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    await act(async () => {
      fireEvent.keyDown(filter, { key: 'Escape' });
    });
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('closes an empty filter on blur, and keeps a set one open', async () => {
    await renderPlan();
    const filter = await openFilter();
    await act(async () => {
      fireEvent.blur(filter);
    });
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
    const set = await openFilter();
    fireEvent.change(set, { target: { value: 'Hash' } });
    await act(async () => {
      fireEvent.blur(set);
    });
    expect(screen.getByLabelText('Filter the plan')).toHaveValue('Hash');
  });

  it("a finding's row selects the node it names", async () => {
    await renderPlan();
    const strip = screen.getByTestId('explain-insights');
    // The leading finding as one line, with Show step near it.
    expect(within(strip).getAllByTestId('plan-finding')).toHaveLength(1);
    fireEvent.click(within(strip).getByTestId('plan-finding-show'));
    expect(bodyRows().some((row) => row.getAttribute('aria-selected') === 'true')).toBe(true);
    expect(screen.getByTestId('plan-node-panel')).toBeInTheDocument();
    // The step is open now, so its line has no Show step.
    expect(within(strip).queryByTestId('plan-finding-show')).toBeNull();
  });
});

describe('the width tiers', () => {
  it('wide: every column, and the panel beside the table', async () => {
    boxWidth(1200);
    await renderPlan();
    expect(screen.getByTestId('explain-view')).toHaveAttribute('data-plan-tier', 'wide');
    const heads = () =>
      within(grid())
        .getAllByRole('columnheader')
        .map((h) => h.textContent);
    const closed = heads();
    fireEvent.click(bodyRows()[1]!);
    // The column set does not change when the panel opens.
    expect(heads()).toEqual(closed);
    expect(screen.getByRole('complementary', { name: 'Step details' })).toBeInTheDocument();
  });

  it('middle: the main columns, and the panel under the selected row', async () => {
    boxWidth(600);
    await renderPlan();
    expect(grid()).toHaveAttribute('data-tier', 'middle');
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual(['Step', 'Self time, ms', 'Share', 'Rows']);
    fireEvent.click(bodyRows()[1]!);
    expect(within(grid()).getByTestId('plan-node-panel')).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Step details' })).toBeNull();
  });

  it("narrow: the step and its share, and the panel takes the table's place until Back to plan", async () => {
    boxWidth(320);
    await renderPlan();
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    // A narrow table keeps the step and its self time to the last.
    expect(headers).toEqual(['Step', 'Self time, ms']);
    fireEvent.click(bodyRows()[1]!);
    expect(screen.queryByRole('treegrid')).toBeNull();
    expect(screen.getByTestId('plan-node-panel')).toBeInTheDocument();
    expect(screen.getByTestId('plan-back')).toHaveTextContent('Back to plan');
    fireEvent.click(screen.getByTestId('plan-back'));
    expect(grid()).toBeInTheDocument();
    // The selection survives the panel.
    expect(bodyRows()[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('260 px: a row is the step and its self time, with no stub of its relation', async () => {
    boxWidth(260);
    await renderPlan();
    const rows = bodyRows();
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      // The step cell shows the step's name and no cut relation or join word.
      const cell = row.querySelector('[role="gridcell"]') as HTMLElement;
      expect(cell.textContent).not.toMatch(/sales\.|inner join/);
      // The title keeps every part.
      expect(cell.querySelector('[title]')?.getAttribute('title') ?? '').not.toBe('');
    }
  });

  it.each([
    ['beside the table', 1200],
    ['under the row', 600],
    ["in the table's place", 320]
  ])(
    "the panel's sticky header %s paints the plan's ground token, never a colour read from the page",
    async (_place, width) => {
      const ground = 'var(--plan-ground, var(--color-background))';
      boxWidth(width);
      await renderPlan();
      expect(screen.getByTestId('explain-view').style.backgroundColor).toBe(ground);
      fireEvent.click(bodyRows()[1]!);
      expect(screen.getByTestId('plan-panel-header').style.backgroundColor).toBe(ground);
    }
  );
});

describe('a SQLite plan', () => {
  it('has no measure column and no rows column, and its synthetic root takes no row', async () => {
    await renderPlan(
      sqliteExplainDocument({
        nodeType: 'QUERY PLAN',
        children: [
          { nodeType: 'SCAN o', children: [] },
          { nodeType: 'USE TEMP B-TREE FOR ORDER BY', children: [] }
        ]
      })
    );
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual(['Step']);
    expect(bodyRows().map((row) => row.getAttribute('aria-level'))).toEqual(['1', '1']);
    // SQLite runs nothing for its plan: the short words say so, the title the sentence.
    expect(screen.getByTestId('plan-mode')).toHaveTextContent(/^Planned only, nothing ran$/);
    expect(screen.getByTestId('plan-mode').getAttribute('title')).toBe('Nothing ran.');
  });
});

describe('the history and the compare', () => {
  /** Two plans of the tab: the Seq Scan join before, and the shown one. */
  const historyOf = (over: Partial<PlanHistoryView> = {}): PlanHistoryView => ({
    items: [
      {
        id: 'op1',
        position: 1,
        time: '14:00',
        measure: '5.00 ms',
        mode: 'Analyze',
        label: 'Plan 1 of 2 · 14:00 · 5.00 ms'
      },
      {
        id: 'op2',
        position: 2,
        time: '14:02',
        measure: '4.00 ms',
        mode: 'Analyze',
        label: 'Plan 2 of 2 · 14:02 · 4.00 ms'
      }
    ],
    shownId: 'op2',
    latestId: 'op2',
    baseline: null,
    show: vi.fn(),
    compareWith: vi.fn(),
    ...over
  });

  it("the header's menu names the shown plan, and an older plan says so with the way back", async () => {
    const show = vi.fn();
    await renderPlan(JOIN, historyOf({ shownId: 'op1', show }));
    expect(screen.getByTestId('plan-history-menu')).toHaveTextContent(
      'Plan 1 of 2 · 14:00 · 5.00 ms'
    );
    expect(screen.getByTestId('plan-older')).toHaveTextContent(
      'An older plan of this tab, from 14:00. The latest is plan 2 of 2.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Show the latest' }));
    expect(show).toHaveBeenCalledWith('op2');
  });

  it('a compare groups Previous and Current under each metric, marks a new step, and draws the gone steps as rows', async () => {
    const baseline = {
      id: 'op1',
      model: postgresqlPlanModel(capturedPlan('pg18-nestloop')),
      words: 'plan 1 of 2, 14:00'
    };
    await renderPlan(JOIN, historyOf({ baseline }));
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    // Previous before Current, the readout's order.
    expect(headers).toEqual([
      'Step',
      'Previous',
      'Current',
      'Share',
      'Previous',
      'Current',
      'Est. rows'
    ]);
    expect(
      within(grid())
        .getAllByRole('columnheader')
        .map((h) => h.getAttribute('aria-label'))
        .filter(Boolean)
    ).toEqual([
      'Self time, ms, previous',
      'Self time, ms, current',
      'Rows, previous',
      'Rows, current'
    ]);
    expect(screen.getByTestId('plan-compare-groups')).toHaveTextContent('Self time, msRows');
    expect(screen.getByTestId('plan-compare')).toHaveTextContent(
      'Compared with plan 1 of 2, 14:00.'
    );
    expect(within(grid()).getAllByText('new').length).toBeGreaterThan(0);
    // "gone" and "new" are a small tag after the name, and the readout says no change in words: the
    // verdict says it one time.
    const tags = within(grid())
      .getAllByTestId('plan-step-tag')
      .map((tag) => tag.textContent);
    expect(tags).toContain('new');
    expect(tags).toContain('gone');
    expect(screen.queryByTestId('plan-readout-change')).toBeNull();
    expect(screen.getByTestId('plan-readout').textContent).not.toMatch(
      /about the same|faster|slower/
    );
    // A gone step is a quiet row at its old place, marked "gone", with its numbers in Previous.
    const gone = [...document.querySelectorAll('[data-gone="true"]')];
    expect(gone.length).toBeGreaterThan(0);
    expect(gone[0]?.textContent).toMatch(/gone/);
    expect(screen.queryByTestId('plan-gone')).toBeNull();
  });

  it('a click on a gone row selects nothing, and only one row is selected', async () => {
    const baseline = {
      id: 'op1',
      model: postgresqlPlanModel(capturedPlan('pg18-nestloop')),
      words: 'plan 1 of 2, 14:00'
    };
    await renderPlan(JOIN, historyOf({ baseline }));
    const gone = document.querySelector('[data-gone="true"]') as HTMLElement;
    const sameId = gone.getAttribute('data-plan-node')?.replace('gone-', '') ?? '';
    fireEvent.click(gone);
    expect(gone.getAttribute('aria-selected')).not.toBe('true');
    // The shown step with the gone step's id is not selected by the click either.
    const shown = document.querySelector(`[data-plan-node="${sameId}"]`);
    expect(shown?.getAttribute('aria-selected')).not.toBe('true');
    expect(document.querySelectorAll('[role="row"][aria-selected="true"]').length).toBeLessThan(2);
  });

  it('the panel of a matched step shows the older plan first', async () => {
    const baseline = {
      id: 'op1',
      model: postgresqlPlanModel(capturedPlan('pg18-nestloop')),
      words: 'plan 1 of 2, 14:00'
    };
    await renderPlan(JOIN, historyOf({ baseline }));
    const matched = [...document.querySelectorAll('[role="row"][data-plan-node]')].find(
      (row) => row.getAttribute('data-gone') !== 'true' && !/new/.test(row.textContent ?? '')
    ) as HTMLElement;
    fireEvent.click(matched);
    const before = screen.getByTestId('plan-node-before');
    const now = screen.getByTestId('plan-node-metrics');
    expect(before.compareDocumentPosition(now) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('In this plan')).toBeInTheDocument();
  });

  /** The compare of the join with the older nested-loop plan, at a plan box of `px`. */
  const compareAt = async (px: number) => {
    boxWidth(px);
    const baseline = {
      id: 'op1',
      model: postgresqlPlanModel(capturedPlan('pg18-nestloop')),
      words: 'plan 1 of 2, 14:00'
    };
    await renderPlan(JOIN, historyOf({ baseline }));
    return within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
  };

  it('a compare in the middle tier drops Share and Est. rows first, and keeps both pairs', async () => {
    const headers = await compareAt(800);
    expect(grid()).toHaveAttribute('data-tier', 'middle');
    expect(headers).toEqual(['Step', 'Previous', 'Current', 'Previous', 'Current']);
    expect(screen.getByTestId('plan-compare-groups')).toHaveTextContent(/^Self time, msRows$/);
  });

  it('a compare in the narrow tier keeps the measure pair and drops the Rows pair last', async () => {
    const headers = await compareAt(520);
    expect(grid()).toHaveAttribute('data-tier', 'narrow');
    expect(headers).toEqual(['Step', 'Previous', 'Current']);
    expect(screen.getByTestId('plan-compare-groups')).toHaveTextContent(/^Self time, ms$/);
  });

  it("draws a step's finding mark in its step cell, beside the name", async () => {
    await renderPlan();
    const marks = [...document.querySelectorAll('[data-testid^="plan-mark-"]')];
    expect(marks.length).toBeGreaterThan(0);
    for (const mark of marks) {
      const row = mark.closest('[role="row"]');
      expect(row?.querySelector('[role="gridcell"], [role="rowheader"]')?.contains(mark)).toBe(
        true
      );
      // The tooltip is on the glyph, which a screen reader skips: the findings are said one
      // time, by the hidden text, and no element names them a second time.
      const glyph = mark.querySelector('[aria-hidden="true"]');
      expect(glyph?.getAttribute('title')).toMatch(/^(Warning|Note|Good)/);
      expect(mark.querySelector('[role="img"], [aria-label]')).toBeNull();
      expect(mark.querySelector('.sr-only')?.textContent).toBe(glyph?.getAttribute('title'));
    }
  });

  it("says a sharded aggregate's shares are of the shards' measured time", () => {
    const columns = {
      measure: 'time',
      rows: 'actual',
      estimate: false,
      loops: false,
      mongodb: { examined: true, keys: true, merge: true }
    } as never;
    expect(headerOf('share', columns, false).tip).toBe(
      "The step's share of the shards' measured time: the merge part has no numbers."
    );
  });

  it('a column with no pair keeps its own name', () => {
    const columns = { measure: 'time', rows: 'actual', estimate: false, loops: false } as never;
    const shown: Column[] = ['node', 'measure', 'rows'];
    expect(groupOf('rows', columns, shown)).toBeUndefined();
    expect(headerOf('rows', columns, false).label).toBe('Rows');
  });

  it('a compare of a plan with no measure adds no Previous measure column', async () => {
    const sqlite = sqliteExplainDocument({
      nodeType: 'QUERY PLAN',
      children: [{ nodeType: 'SCAN o', children: [] }]
    });
    const baseline = {
      id: 'op1',
      model: postgresqlPlanModel(capturedPlan('pg18-nestloop')),
      words: 'plan 1 of 2, 14:00'
    };
    await renderPlan(sqlite, historyOf({ baseline }));
    const headers = within(grid())
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(headers).toEqual(['Step']);
    // No pair, so no row of group names above the headings.
    expect(screen.queryByTestId('plan-compare-groups')).toBeNull();
  });

  it('no menu with one plan', async () => {
    await renderPlan(JOIN, historyOf({ items: historyOf().items.slice(1) }));
    expect(screen.queryByTestId('plan-history-menu')).toBeNull();
  });
});

describe('advice with no statement', () => {
  it("shows in the node panel as a line, as the spill's work_mem", async () => {
    await renderPlan(documentOf(capturedPlan('pg18-sortspill')));
    const spill = screen
      .getAllByTestId('plan-finding')
      .find((line) => line.textContent?.includes('wrote to disk'));
    fireEvent.click(within(spill!).getByTestId('plan-finding-show'));
    const panel = screen.getByTestId('plan-node-panel');
    expect(within(panel).getByTestId('plan-finding-advice')).toHaveTextContent(
      'work_mem is the setting that bounds this memory'
    );
  });
});

describe('the keyboard and the focus around the node panel', () => {
  it("middle: a key on the panel's buttons stays the button's, not the grid's", async () => {
    boxWidth(600);
    await renderPlan();
    fireEvent.click(bodyRows()[1]!);
    const close = within(grid()).getByRole('button', { name: 'Close the details' });
    const enter = fireEvent.keyDown(close, { key: 'Enter' });
    expect(enter).toBe(true);
    fireEvent.keyDown(close, { key: 'ArrowDown' });
    expect(bodyRows()[1]).toHaveAttribute('aria-selected', 'true');
  });

  it('narrow: the panel takes the focus when it opens, and Back to plan gives it back to the grid', async () => {
    boxWidth(320);
    await renderPlan();
    grid().focus();
    await press('ArrowDown');
    await press('Enter');
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByTestId('plan-back'));
    fireEvent.click(screen.getByTestId('plan-back'));
    await act(async () => {});
    expect(document.activeElement).toBe(grid());
  });
});

describe('a filter that matches no step (look D)', () => {
  it('says so, and Clear filter clears it', async () => {
    await renderPlan();
    fireEvent.change(await openFilter(), { target: { value: 'zzz' } });
    expect(screen.getByTestId('plan-no-match')).toHaveTextContent('No steps match');
    fireEvent.click(screen.getByRole('button', { name: 'Clear filter' }));
    expect(screen.queryByTestId('plan-no-match')).toBeNull();
    expect(screen.getByLabelText('Filter the plan')).toHaveValue('');
  });
});

describe('a step the filter does not match', () => {
  it('reads in the muted text colour, not at half opacity, so its text keeps its contrast', async () => {
    await renderPlan();
    fireEvent.change(await openFilter(), { target: { value: 'Hash Join' } });
    const rows = bodyRows();
    const dimmed = rows.filter((row) => row.getAttribute('data-dimmed') === 'true');
    expect(dimmed.length).toBeGreaterThan(0);
    for (const row of dimmed) {
      expect(row.className).not.toMatch(/opacity/);
      expect(row.getAttribute('style')).toContain('--color-foreground: var(--plan-fg-3)');
    }
    // A dimmed row's share bar and finding mark are dimmed with it.
    for (const row of dimmed) {
      expect(row.getAttribute('style')).toContain('--plan-bar:');
      expect(row.getAttribute('style')).toContain('--plan-mark: var(--plan-fg-3)');
    }
    // A leaf's filter: the match is at full contrast with a mark, and the rows on its path use the
    // secondary token.
    const leaf = rows[rows.length - 1]?.getAttribute('data-plan-node') as string;
    const kind = within(rows[rows.length - 1] as HTMLElement).getAllByText(/\w/)[0]?.textContent;
    fireEvent.change(screen.getByLabelText('Filter the plan'), { target: { value: kind } });
    const lit = bodyRows();
    const match = lit.find((row) => row.getAttribute('data-plan-node') === leaf);
    expect(match).toHaveAttribute('data-match', 'true');
    expect(match?.getAttribute('style') ?? '').not.toContain('--color-foreground:');
    // No accent line on one edge of the row (a UI smell): contrast says it.
    expect(match?.getAttribute('style') ?? '').not.toContain('box-shadow');
    const path = lit.filter(
      (row) =>
        row.getAttribute('data-dimmed') !== 'true' && row.getAttribute('data-match') !== 'true'
    );
    expect(path.length).toBeGreaterThan(0);
    for (const row of path) {
      expect(row.getAttribute('style')).toContain('--color-foreground: var(--plan-fg-2)');
    }
  });
});

describe('the aids for a beginner', () => {
  it("says each step's key detail after its name, and keeps the plain sentence in the row's tooltip", async () => {
    boxWidth(1200);
    await renderPlan();
    expect(within(grid()).queryAllByTestId('plan-step-description')).toEqual([]);
    const details = within(grid())
      .getAllByTestId('plan-step-detail')
      .map((each) => each.textContent);
    expect(details.length).toBeGreaterThan(0);
    // The step cell's title carries the sentence a What it does column would.
    const titles = [...grid().querySelectorAll('[role="row"] [title]')].map((each) =>
      each.getAttribute('title')
    );
    expect(titles.some((title) => title?.includes('Reads the table row by row'))).toBe(true);
  });

  it('draws no key detail in the narrow tier', async () => {
    boxWidth(420);
    await renderPlan();
    expect(within(grid()).queryAllByTestId('plan-step-detail')).toEqual([]);
  });

  it('opens with a verdict', async () => {
    await renderPlan();
    expect(screen.getByTestId('plan-verdict').textContent).toMatch(
      /^(\d+ problems?|No problem found\..*|No problem found in this plan\.)$/
    );
  });

  it('opens the legend as rows from its ? button, and Escape closes it', async () => {
    await renderPlan();
    const trigger = screen.getByRole('button', { name: 'How to read this plan' });
    await act(async () => {
      trigger.focus();
      fireEvent.click(trigger);
    });
    const box = screen.getByRole('dialog', { name: 'How to read this plan' });
    const terms = within(box)
      .getAllByRole('term')
      .map((term) => term.textContent);
    expect(terms).toContain('Share');
    expect(terms).toContain('The tree');
    // The finding marks are drawn, each named by its word.
    for (const word of ['Warning', 'Note', 'Good sign']) {
      expect(within(box).getByRole('img', { name: word })).toBeInTheDocument();
    }
    expect(box.textContent).toContain('The engine can go back and forth between them.');
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    });
    expect(screen.queryByRole('dialog', { name: 'How to read this plan' })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('drops the columns in one order as the table narrows', () => {
    const columns = { measure: 'time', rows: 'actual', estimate: true, loops: false } as never;
    // 900 px and wider: Total after Self time.
    expect(gridColumnsOf(columns, 'wide', false, true)).toEqual([
      'node',
      'measure',
      'total',
      'share',
      'rows',
      'estimate'
    ]);
    // Total goes first, then Est. rows.
    expect(gridColumnsOf(columns, 'wide', false, false)).toEqual([
      'node',
      'measure',
      'share',
      'rows',
      'estimate'
    ]);
    expect(gridColumnsOf(columns, 'middle', false, false)).toEqual([
      'node',
      'measure',
      'shareBar',
      'rows'
    ]);
    // Then the share bar, keeping its percent, then Rows: at 260 px the step and its self time.
    expect(gridColumnsOf(columns, 'narrow', false, false, false, 480)).toEqual([
      'node',
      'measure',
      'sharePct',
      'rows'
    ]);
    expect(gridColumnsOf(columns, 'narrow', false, false, false, 260)).toEqual(['node', 'measure']);
    // A compare shows no Total.
    expect(gridColumnsOf(columns, 'wide', true, true)).not.toContain('total');
    // A plan with no time has no Total.
    expect(
      gridColumnsOf({ ...(columns as object), measure: 'cost' } as never, 'wide')
    ).not.toContain('total');
  });

  it('keeps the Current measure only in a compare under 300 px, so the Step column holds its names', () => {
    const columns = { measure: 'time', rows: 'actual', estimate: true, loops: false } as never;
    expect(gridColumnsOf(columns, 'narrow', true)).toEqual(['node', 'measureBefore', 'measure']);
    expect(gridColumnsOf(columns, 'narrow', true, true, true)).toEqual(['node', 'measure']);
  });
});

describe('the Time view', () => {
  const timeTree = () => screen.getByRole('tree', { name: 'Plan by time' });
  const toTime = async () => {
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Time' }));
    });
  };

  it('is offered for a plan with time', async () => {
    await renderPlan();
    expect(screen.getByRole('radio', { name: 'Time' })).toBeInTheDocument();
  });

  it('is not offered for a SQLite plan, which has neither time nor cost', async () => {
    await renderPlan(
      sqliteExplainDocument({
        nodeType: 'QUERY PLAN',
        children: [{ nodeType: 'SCAN o', children: [] }]
      })
    );
    expect(screen.queryByRole('radio', { name: 'Time' })).toBeNull();
  });

  it('draws the steps as bars, says what the width is, and shares the selection with the table', async () => {
    await renderPlan();
    await toTime();
    expect(screen.queryByRole('treegrid')).toBeNull();
    // The default reading is in the "?" legend: no line over the bars.
    expect(screen.queryByTestId('plan-time-width')).toBeNull();
    const items = within(timeTree()).getAllByRole('treeitem');
    expect(items.length).toBeGreaterThan(2);
    expect(items[0]?.getAttribute('aria-label')).toMatch(/^Hash Join, .* ms/);
    // The keyboard: Down to the first child, Enter opens its panel.
    await act(async () => {
      fireEvent.keyDown(timeTree(), { key: 'ArrowDown' });
    });
    await act(async () => {
      fireEvent.keyDown(timeTree(), { key: 'Enter' });
    });
    expect(screen.getByTestId('plan-node-panel')).toBeInTheDocument();
    const selected = within(timeTree())
      .getAllByRole('treeitem')
      .find((item) => item.getAttribute('aria-selected') === 'true');
    expect(selected?.getAttribute('aria-level')).toBe('2');
    // Back to the table: the same step is selected.
    await act(async () => {
      fireEvent.click(screen.getByRole('radio', { name: 'Steps' }));
    });
    expect(bodyRows().filter((row) => row.getAttribute('aria-selected') === 'true')).toHaveLength(
      1
    );
  });

  it('zooms with z and out with Escape, with a path of buttons', async () => {
    await renderPlan();
    await toTime();
    await act(async () => {
      fireEvent.keyDown(timeTree(), { key: 'ArrowDown' });
    });
    await act(async () => {
      fireEvent.keyDown(timeTree(), { key: 'z' });
    });
    const path = screen.getByRole('navigation', { name: 'Zoom path' });
    expect(within(path).getByRole('button', { name: 'Whole plan' })).toBeInTheDocument();
    await act(async () => {
      fireEvent.keyDown(timeTree(), { key: 'Escape' });
    });
    expect(screen.queryByRole('navigation', { name: 'Zoom path' })).toBeNull();
  });

  it('draws the filter in the three levels of the table', async () => {
    await renderPlan();
    await toTime();
    fireEvent.change(await openFilterFrom(timeTree()), { target: { value: 'Hash Join' } });
    const items = within(timeTree()).getAllByRole('treeitem');
    const match = items.find((item) => /^Hash Join/.test(item.getAttribute('aria-label') ?? ''));
    // No accent line on one edge of the bar: the match keeps full contrast.
    expect(match?.getAttribute('style') ?? '').not.toContain('inset 2px 0 0');
    const rest = items.filter((item) => item !== match);
    expect(
      rest.every((item) => (item.getAttribute('style') ?? '').includes('--color-foreground-'))
    ).toBe(true);
  });
});

/** `/` on the Time view's tree opens the filter. */
async function openFilterFrom(tree: HTMLElement): Promise<HTMLElement> {
  await act(async () => {
    fireEvent.keyDown(tree, { key: '/' });
  });
  return screen.getByLabelText('Filter the plan');
}
