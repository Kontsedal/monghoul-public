/**
 * The Time view's keyboard, focus, Escape, markers and names, drawn through the real explain bridge
 * over the real controller.
 */
import { __resetServicesForTest, registerToastService } from '@renderer/platform/services';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { testHarness } from '@tests/helpers/client/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/platform/client', () => ({ trpcClient: {} }));

import { explainViewController } from '@renderer/results/views/explainView/explainView.controller';
import { AdvancedExplainView } from '@renderer/results/views/explainView/index';
import { planFindingsOf } from '@renderer/results/views/explainView/planModel/planStrip';
import { readPostgresqlPlan } from '@shared/providers/postgresql/postgresqlPlan';
import type { SqlExplainRequest } from '@shared/providers/sql/sqlExplain';
import {
  ANALYZE as ANALYZE_REQUEST,
  capturedModel,
  capturedPlan,
  documentOf,
  planResult
} from '@tests/helpers/client/planFixtures';
import { useSession } from '@tests/helpers/client/useSession';

function Harness({ data }: { data: Record<string, unknown> }) {
  const api = useSession(explainViewController, undefined);
  return <AdvancedExplainView api={api} data={data} />;
}

async function renderDocument(data: Record<string, unknown>) {
  const harness = testHarness();
  render(<Harness data={data} />, { wrapper: harness.wrapper });
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole('radio', { name: 'Time' }));
  });
}

const tree = () => screen.getByRole('tree', { name: 'Plan by time' });
const press = async (target: Element, key: string) => {
  await act(async () => {
    fireEvent.keyDown(target, { key });
  });
};
/** The step the panel shows, by its heading. */
const panelStep = () => within(screen.getByTestId('plan-node-panel')).getByRole('heading');

beforeEach(() => {
  __resetServicesForTest();
  registerToastService({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() });
});
afterEach(() => vi.restoreAllMocks());

describe('a step with no measure', () => {
  it('is a 1 px marker inside its parent, with no padding', async () => {
    const scan = (ms: number, loops: number) => ({
      'Node Type': 'Seq Scan',
      'Relation Name': 't',
      'Actual Total Time': ms,
      'Actual Rows': 1,
      'Actual Loops': loops,
      'Total Cost': 1,
      'Plan Rows': 1
    });
    const text = JSON.stringify([
      {
        Plan: {
          'Node Type': 'Append',
          'Actual Total Time': 10,
          'Actual Rows': 1,
          'Actual Loops': 1,
          'Total Cost': 3,
          'Plan Rows': 3,
          Plans: [scan(10, 1), scan(0, 0), scan(0, 0)]
        },
        'Execution Time': 10
      }
    ]);
    const plan = readPostgresqlPlan(planResult(text));
    if (!plan) throw new Error('no plan');
    await renderDocument(documentOf(plan));
    for (const id of ['0.1', '0.2']) {
      const bar = screen.getByTestId(`plan-time-bar-${id}`);
      expect(bar.dataset['marker']).toBe('true');
      // happy-dom drops a `min()` width it cannot compute, so the test reads the written style.
      const style = bar.getAttribute('style') ?? '';
      expect(style).not.toMatch(/padding-inline:\s*[1-9]/);
      expect(style).not.toMatch(/left:\s*100%/);
      expect(Number.parseFloat(bar.style.left)).toBeLessThan(100);
    }
  });
});

describe('the active step is the plan selection', () => {
  it("opens the step a finding's Show step chose, not the step the arrows left", async () => {
    const name = 'pg18-sortspill';
    const finding = planFindingsOf(capturedModel(name)).find((f) => f.nodeId);
    expect(finding?.nodeId).toBeDefined();
    await renderDocument(documentOf(capturedPlan(name)));
    tree().focus();
    // The arrows go to the root's first child, which is not the finding's step.
    await press(tree(), 'ArrowDown');
    const keyboard = screen.getAllByRole('treeitem').find((item) => item.ariaSelected === 'true');
    expect(keyboard?.dataset['testid']).not.toBe(`plan-time-bar-${finding?.nodeId}`);
    await act(async () => {
      fireEvent.click(screen.getAllByTestId('plan-finding-show')[0] as HTMLElement);
    });
    const shown = panelStep().textContent;
    tree().focus();
    await press(tree(), 'Enter');
    expect(panelStep().textContent).toBe(shown);
  });
});

describe('focus and Escape', () => {
  it('gives the focus back to the Time tree when the filter closes, and on ArrowDown', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    tree().focus();
    await press(tree(), '/');
    const field = screen.getByLabelText('Filter the plan');
    expect(document.activeElement).toBe(field);
    await press(field, 'ArrowDown');
    expect(document.activeElement).toBe(tree());
    await press(tree(), '/');
    await press(screen.getByLabelText('Filter the plan'), 'Escape');
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
    expect(document.activeElement).toBe(tree());
  });

  it("closes the panel on Escape from the panel's button, and keeps the key from the window", async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    const windowKeys = vi.fn();
    window.addEventListener('keydown', windowKeys);
    try {
      await act(async () => {
        fireEvent.click(screen.getAllByRole('treeitem')[1] as HTMLElement);
      });
      const close = within(screen.getByTestId('plan-node-panel')).getByRole('button', {
        name: 'Close the details'
      });
      close.focus();
      await press(close, 'Escape');
      expect(screen.queryByTestId('plan-node-panel')).toBeNull();
      expect(windowKeys).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener('keydown', windowKeys);
    }
  });

  it('zooms out, then closes the panel, then the filter, one Escape each, from the tree', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    tree().focus();
    await press(tree(), '/');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter the plan'), { target: { value: 'Seq' } });
    });
    tree().focus();
    await press(tree(), 'ArrowDown');
    await press(tree(), 'Enter');
    await press(tree(), 'z');
    expect(screen.getByRole('navigation', { name: 'Zoom path' })).toBeInTheDocument();
    await press(tree(), 'Escape');
    expect(screen.queryByRole('navigation', { name: 'Zoom path' })).toBeNull();
    expect(screen.getByTestId('plan-node-panel')).toBeInTheDocument();
    await press(tree(), 'Escape');
    expect(screen.queryByTestId('plan-node-panel')).toBeNull();
    expect(screen.getByLabelText('Filter the plan')).toBeInTheDocument();
    await press(tree(), 'Escape');
    expect(screen.queryByLabelText('Filter the plan')).toBeNull();
  });
});

describe('a bar says which step it is', () => {
  it("names the step's table and alias, as the table does", async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    const names = screen.getAllByRole('treeitem').map((item) => item.getAttribute('aria-label'));
    expect(names.some((each) => /^Seq Scan on \S+/.test(each ?? ''))).toBe(true);
  });
});

describe('the label on the own part', () => {
  it("puts each bar's label at its start, where its own part is", async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    for (const label of screen.queryAllByTestId('plan-time-label')) {
      expect(Number(label.dataset['labelFrom'])).toBe(0);
    }
    expect(screen.getByRole('radio', { name: 'Steps' })).toBeInTheDocument();
  });

  it('draws a key of two fills in place of the caption', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    expect(screen.getByTestId('plan-time-key')).toHaveTextContent('Own timeSteps under it');
    expect(screen.queryByTestId('plan-time-width')).toBeNull();
  });

  it('draws the swatches 16 by 10 px, the own one in the fill of the bar the eye lands on', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    const swatches = [...screen.getByTestId('plan-time-key').querySelectorAll('[data-swatch]')];
    expect(swatches).toHaveLength(2);
    for (const swatch of swatches) expect(swatch.className).toMatch(/\bw-4\b.*\bh-2\.5\b/);
    const hot = [...document.querySelectorAll('[role="treeitem"]')].some(
      (bar) => bar.getAttribute('data-heat') === 'hot'
    );
    expect(swatches[0]?.getAttribute('data-swatch')).toBe(hot ? 'hot' : 'warm');
  });
});

describe('the tooltip of a bar', () => {
  it("leads with the step's own time, its time with the steps under it and its share", async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    fireEvent.mouseEnter(screen.getByTestId('plan-time-bar-0'));
    const first = screen.getByTestId('plan-time-tip-head');
    expect(first.textContent).toMatch(
      /^Hash Join .*· [\d.~]+ ms own · [\d.~]+ ms with the steps under it · \d+%$/
    );
  });

  it('opens on keyboard focus too, for a bar too narrow for a label', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    await press(tree(), 'ArrowDown');
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(screen.getByTestId('plan-time-tip')).toBeInTheDocument();
  });
});

describe('no accent line on one edge of a bar', () => {
  it('draws a bar with a warning with no coloured line, the mark says the finding', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    const bars = screen.getAllByRole('treeitem');
    for (const bar of bars) {
      const style = bar.getAttribute('style') ?? '';
      expect(style).not.toContain('var(--color-warning)');
      expect(style).not.toMatch(/inset 0 \dpx 0|inset \dpx 0 0/);
    }
  });

  it('keeps the mark amber on a fill, on a small chip of the ground', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    for (const chip of document.querySelectorAll('[data-on-fill="true"]')) {
      expect(chip.getAttribute('style') ?? '').toContain('--plan-ground');
      expect(chip.getAttribute('style') ?? '').not.toContain('--plan-mark');
    }
  });
});

describe('the legend says what the Time view shows now', () => {
  it('names the own part at the left and the steps under it, with no gap row and no red', async () => {
    await renderDocument(documentOf(capturedPlan('pg18-hashbatches')));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'How to read this plan' }));
    });
    const box = screen.getByRole('dialog', { name: 'How to read this plan' });
    expect(box.textContent).not.toMatch(/The gap/);
    expect(box.textContent).toMatch(/Own time.+filled part at the left of a bar/);
    expect(box.textContent).toMatch(/Steps under it/);
    expect(box.textContent).not.toMatch(/\bred\b|error colour/i);
    expect(box.textContent).toMatch(/A direct index read has a check/);
  });
});

/** A PostgreSQL plan node as EXPLAIN (FORMAT JSON) writes it, with the fields given only. */
const pgNode = (type: string, fields: Record<string, unknown>, children: unknown[] = []) => ({
  'Node Type': type,
  ...fields,
  ...(children.length > 0 ? { Plans: children } : {})
});

async function renderPlan(
  root: Record<string, unknown>,
  explain: Parameters<typeof planResult>[1],
  top: Record<string, unknown> = {}
) {
  const plan = readPostgresqlPlan(planResult(JSON.stringify([{ Plan: root, ...top }]), explain));
  if (!plan) throw new Error('no plan');
  await renderDocument(documentOf(plan));
}

const ESTIMATE: SqlExplainRequest = { mode: 'estimate', options: [] };
const cost = (total: number, rows = 10) => ({ 'Total Cost': total, 'Plan Rows': rows });
const ran = (ms: number, rows: number) => ({
  'Actual Total Time': ms,
  'Actual Rows': rows,
  'Actual Loops': 1,
  'Total Cost': 1,
  'Plan Rows': 1
});

/** Hovers a bar whose box is `rect`, as the pointer would, and answers the tooltip. */
async function hover(id: string, rect: Partial<DOMRect>) {
  const bar = screen.getByTestId(`plan-time-bar-${id}`);
  bar.getBoundingClientRect = () =>
    ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, ...rect }) as DOMRect;
  await act(async () => {
    fireEvent.mouseEnter(bar);
  });
  return screen.getByTestId('plan-time-tip');
}

describe('a plan that did not run', () => {
  it('sizes the bars by cost, says the cost in the tooltip, and invents no time or rows', async () => {
    await renderPlan(
      pgNode('Hash Join', cost(300), [
        pgNode('Seq Scan', { ...cost(100), 'Relation Name': 'orders' })
      ]),
      ESTIMATE
    );
    expect(screen.queryByTestId('plan-time-key')).toBeNull();
    const tip = await hover('0', { top: 40, bottom: 64, left: 20 });
    const head = within(tip).getByTestId('plan-time-tip-head').textContent ?? '';
    expect(head).toMatch(/^Hash Join · cost 200 own · cost 300 with the steps under it/);
    expect(head).not.toMatch(/ms/);
    expect(tip.textContent).not.toMatch(/Rows:/);
    // The axis is in cost too: no unit after its numbers.
    expect(screen.getByTestId('plan-time-axis').textContent).not.toMatch(/ms/);
  });
});

describe('the tooltip of a plan that ran', () => {
  it('names the rows a step read, and leaves out an own time the server did not give', async () => {
    await renderPlan(
      pgNode('Gather', { 'Actual Rows': 5, 'Actual Loops': 1, 'Total Cost': 9, 'Plan Rows': 5 }, [
        pgNode('Seq Scan', { ...ran(8, 5), 'Relation Name': 'orders' })
      ]),
      ANALYZE_REQUEST,
      { 'Execution Time': 8 }
    );
    const tip = await hover('0.0', { top: 40, bottom: 64, left: 20 });
    expect(tip.textContent).toMatch(/Rows: 5/);
    expect(within(tip).getByTestId('plan-time-tip-head').textContent).toMatch(/ms own/);
    await act(async () => {
      fireEvent.mouseLeave(screen.getByTestId('plan-time-bar-0.0'));
    });
    expect(screen.queryByTestId('plan-time-tip')).toBeNull();
  });

  it('opens below a bar with room under it, and above a bar at the bottom of the window', async () => {
    await renderPlan(
      pgNode('Hash Join', ran(10, 4), [pgNode('Seq Scan', { ...ran(6, 4), 'Relation Name': 't' })]),
      ANALYZE_REQUEST
    );
    const below = await hover('0', { top: 40, bottom: 64, left: 20 });
    expect(below.style.top).toBe('70px');
    expect(below.style.opacity).toBe('1');
    const above = await hover('0.0', {
      top: window.innerHeight - 10,
      bottom: window.innerHeight + 14,
      left: 20
    });
    expect(Number.parseFloat(above.style.top)).toBeLessThan(window.innerHeight - 10);
  });
});

describe('the time key and the axis', () => {
  it('a plan where one step takes most of the time keys its own time in the top fill', async () => {
    await renderPlan(
      pgNode('Hash Join', ran(100, 4), [
        pgNode('Seq Scan', { ...ran(95, 4), 'Relation Name': 'big' }),
        pgNode('Seq Scan', { ...ran(1, 4), 'Relation Name': 'small' })
      ]),
      ANALYZE_REQUEST
    );
    const own = screen.getByTestId('plan-time-key').querySelector('[data-swatch]');
    expect(own?.getAttribute('data-swatch')).toBe('hot');
    expect(screen.getByTestId('plan-time-bar-0.0').dataset['heat']).toBe('hot');
  });

  it('a plan with no hot step keys its own time in the warm fill', async () => {
    await renderPlan(
      pgNode('Append', ran(40, 4), [
        pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'a' }),
        pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'b' }),
        pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'c' }),
        pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'd' })
      ]),
      ANALYZE_REQUEST
    );
    const bars = screen.getAllByRole('treeitem');
    expect(bars.some((bar) => bar.dataset['heat'] === 'hot')).toBe(false);
    const own = screen.getByTestId('plan-time-key').querySelector('[data-swatch]');
    expect(own?.getAttribute('data-swatch')).toBe('warm');
  });
});

describe('the keyboard and the zoom path', () => {
  const THREE = () =>
    pgNode('Append', ran(30, 3), [
      pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'a' }),
      pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'b' }),
      pgNode('Seq Scan', { ...ran(10, 1), 'Relation Name': 'c' })
    ]);
  const selected = () =>
    screen
      .getAllByRole('treeitem')
      .find((item) => item.getAttribute('aria-selected') === 'true')
      ?.getAttribute('data-testid');

  it('the arrows move between siblings and up to the parent, and Home goes to the root', async () => {
    await renderPlan(THREE(), ANALYZE_REQUEST);
    tree().focus();
    await press(tree(), 'ArrowDown');
    expect(selected()).toBe('plan-time-bar-0.0');
    await press(tree(), 'ArrowRight');
    await press(tree(), 'ArrowRight');
    expect(selected()).toBe('plan-time-bar-0.2');
    // The last sibling stays the last.
    await press(tree(), 'ArrowRight');
    expect(selected()).toBe('plan-time-bar-0.2');
    await press(tree(), 'ArrowLeft');
    expect(selected()).toBe('plan-time-bar-0.1');
    await press(tree(), 'ArrowUp');
    expect(selected()).toBe('plan-time-bar-0');
    await press(tree(), 'ArrowDown');
    await press(tree(), 'Home');
    expect(selected()).toBe('plan-time-bar-0');
  });

  it('z zooms to the step and names it on the zoom path; Whole plan zooms out', async () => {
    await renderPlan(THREE(), ANALYZE_REQUEST);
    tree().focus();
    await press(tree(), 'ArrowDown');
    await press(tree(), 'ArrowRight');
    await press(tree(), 'z');
    const path = screen.getByRole('navigation', { name: 'Zoom path' });
    expect(within(path).getByRole('button', { current: 'step' }).textContent).toMatch(/Seq Scan/);
    await act(async () => {
      fireEvent.click(screen.getByTestId('plan-time-whole'));
    });
    expect(screen.queryByRole('navigation', { name: 'Zoom path' })).toBeNull();
  });

  it('a double click zooms to a bar; a key the tree does not use goes on to the window', async () => {
    await renderPlan(THREE(), ANALYZE_REQUEST);
    await act(async () => {
      fireEvent.doubleClick(screen.getByTestId('plan-time-bar-0.2'));
    });
    expect(screen.getByRole('navigation', { name: 'Zoom path' })).toBeInTheDocument();
    const other = new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true });
    await act(async () => {
      tree().dispatchEvent(other);
    });
    expect(other.defaultPrevented).toBe(false);
  });
});

describe('the filter on the Time view', () => {
  it('draws the match at full contrast, its path quieter and the rest quietest, with no heat', async () => {
    await renderPlan(
      pgNode('Hash Join', ran(100, 4), [
        pgNode('Seq Scan', { ...ran(95, 4), 'Relation Name': 'big' }),
        pgNode('Index Scan', { ...ran(1, 4), 'Relation Name': 'small', 'Index Name': 'small_pk' })
      ]),
      ANALYZE_REQUEST
    );
    tree().focus();
    await press(tree(), '/');
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Filter the plan'), { target: { value: 'small_pk' } });
    });
    const bar = (id: string) => screen.getByTestId(`plan-time-bar-${id}`);
    expect(bar('0.1').style.color).not.toContain('foreground-tertiary');
    expect(bar('0').style.color).toContain('foreground-secondary');
    expect(bar('0.0').style.color).toContain('foreground-tertiary');
    // The rest drops its heat with its text.
    expect(bar('0.0').dataset['heat']).toBeUndefined();
  });
});
