import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import {
  createPlanView,
  type PlanState
} from '@renderer/results/views/explainView/explainView.planView';
import type {
  PlanHistoryView,
  PlanSource
} from '@renderer/results/views/explainView/explainView.types';
import {
  createPlanViewMemory,
  type PlanViewMemory
} from '@renderer/results/views/explainView/planViewMemory';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanModel } from '@shared/providers/plan/planModel';
import { capturedModel, model, node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it, vi } from 'vitest';

/**
 * The plan table's state: the keyboard's moves, open and closed rows, the selection and its
 * panel, the filter, the findings strip, the copies, and a fresh state for a new plan.
 */

const JOIN = model(
  node('Hash Join', { totalMs: 10, loops: 1 }, [
    node('Seq Scan', { totalMs: 6, loops: 1 }, [], { relation: 'sales.orders' }),
    node('Hash', { totalMs: 1, loops: 1 }, [
      node('Index Scan', { totalMs: 1, loops: 1 }, [], { relation: 'sales.customers' })
    ])
  ])
);
function setup(first: PlanModel | undefined = JOIN) {
  const planModel = signal<PlanModel | undefined>(first);
  const source = signal<PlanSource | undefined>(undefined);
  const history = signal<PlanHistoryView | null>(null);
  const writeText = vi.fn(async (_text: string) => {});
  const toast = { success: vi.fn(), error: vi.fn() };
  const host = defineController((ctx) =>
    createPlanView(ctx, { model: planModel, source, history })
  );
  const c = createTestController(host, {
    deps: { clipboard: { writeText }, toast } as never,
    props: undefined as never
  });
  const ids = () => c.api.rows.peek().map((row) => row.node.id);
  return { api: c.api, planModel, source, history, writeText, toast, ids };
}

/** A finding of the plan model, about `nodeId` or about no node. */
const finding = (title: string, nodeId?: string): PlanFinding => ({
  ruleId: `test.${title}`,
  type: nodeId ? 'warning' : 'info',
  ...(nodeId ? { nodeId } : {}),
  title,
  text: title,
  weight: 0,
  actions: []
});

describe('the keyboard moves', () => {
  it('ArrowDown starts at the first row, and Home and End reach the ends', () => {
    const { api } = setup();
    api.move(1);
    expect(api.selectedId.peek()).toBe('0');
    api.move(1);
    api.move(1);
    expect(api.selectedId.peek()).toBe('0.1');
    api.last();
    expect(api.selectedId.peek()).toBe('0.1.0');
    api.move(1);
    expect(api.selectedId.peek()).toBe('0.1.0');
    api.first();
    api.move(-1);
    expect(api.selectedId.peek()).toBe('0');
  });

  it('ArrowLeft closes an open row then goes to its parent; ArrowRight opens then goes in', () => {
    const { api, ids } = setup();
    api.select('0.1');
    api.left();
    expect(ids()).toEqual(['0', '0.0', '0.1']);
    expect(api.selectedId.peek()).toBe('0.1');
    api.left();
    expect(api.selectedId.peek()).toBe('0');
    api.select('0.1');
    api.right();
    expect(ids()).toEqual(['0', '0.0', '0.1', '0.1.0']);
    api.right();
    expect(api.selectedId.peek()).toBe('0.1.0');
    api.right();
    expect(api.selectedId.peek()).toBe('0.1.0');
  });
});

describe('open and closed rows', () => {
  it('closing a row that holds the selection moves the selection to it', () => {
    const { api, ids } = setup();
    api.select('0.1.0');
    api.toggle('0.1');
    expect(ids()).toEqual(['0', '0.0', '0.1']);
    expect(api.selectedId.peek()).toBe('0.1');
    api.toggle('0.0');
    expect(ids()).toEqual(['0', '0.0', '0.1']);
  });

  it('selecting a node under a closed row opens it', () => {
    const { api, ids } = setup();
    api.toggle('0.1');
    api.select('0.1.0', true);
    expect(ids()).toContain('0.1.0');
    expect(api.panelOpen.peek()).toBe(true);
    api.select('nope');
    expect(api.selectedId.peek()).toBe('0.1.0');
  });
});

describe('the panel', () => {
  it('Enter opens it on the selected node only, and Escape closes it', () => {
    const { api } = setup();
    api.openPanel();
    expect(api.panelOpen.peek()).toBe(false);
    api.select('0.0');
    api.openPanel();
    expect(api.panelOpen.peek()).toBe(true);
    expect(api.selectedNode.peek()?.kind).toBe('Seq Scan');
    api.closePanel();
    expect(api.panelOpen.peek()).toBe(false);
  });

  it("a finding's row selects its node and opens the panel; one about no node does nothing", () => {
    const { api } = setup({
      ...JOIN,
      findings: [finding('Seq Scan on sales.orders', '0.0'), finding('Uses an index')]
    });
    const [scan, loose] = api.findings.peek();
    api.showFinding(loose!);
    expect(api.selectedId.peek()).toBeNull();
    api.showFinding(scan!);
    expect(api.selectedId.peek()).toBe('0.0');
    expect(api.panelOpen.peek()).toBe(true);
  });
});

describe('the filter and the strip', () => {
  it('a filter dims the rest; the strip opens and closes', () => {
    const { api } = setup();
    api.setFilter('customers');
    expect(api.rows.peek().map((row) => row.dimmed)).toEqual([false, true, false, false]);
    expect(api.filter.peek()).toBe('customers');
    api.toggleFindings();
    expect(api.findingsOpen.peek()).toBe(true);
  });
});

describe('a new plan', () => {
  it('gets a fresh state: no selection, no filter, its quiet branches closed', () => {
    const { api, planModel } = setup();
    api.select('0.0', true);
    api.setFilter('x');
    planModel.set(capturedModel('pg18-sortspill'));
    expect(api.selectedId.peek()).toBeNull();
    expect(api.filter.peek()).toBe('');
    expect(api.panelOpen.peek()).toBe(false);
    expect(api.summary.peek()?.engine).toBe('postgresql');
    planModel.set(undefined);
    expect(api.rows.peek()).toEqual([]);
    expect(api.summary.peek()).toBeUndefined();
  });
});

describe('the copies', () => {
  it('copies the text, the Markdown with the statement, and the raw answer, with a toast', async () => {
    const { api, source, writeText, toast } = setup();
    api.copy('raw');
    expect(writeText).not.toHaveBeenCalled();
    expect(api.hasRaw.peek()).toBe(false);
    source.set({ raw: '[{"Plan":{}}]', statement: 'SELECT 1' });
    expect(api.hasRaw.peek()).toBe(true);
    api.copy('raw');
    api.copy('text');
    api.copy('markdown');
    api.copySql('CREATE INDEX ON t (a);');
    await vi.waitFor(() => expect(toast.success).toHaveBeenCalledTimes(4));
    const texts = writeText.mock.calls.map(([text]) => text);
    expect(texts[0]).toBe('[{"Plan":{}}]');
    expect(texts[1]).toMatch(/^Plan \(ANALYZE\)\. /);
    expect(texts[2]).toContain('```sql\nSELECT 1\n```');
    expect(texts[3]).toBe('CREATE INDEX ON t (a);');
    expect(toast.success).toHaveBeenCalledWith("Copied the server's answer");
  });

  it('a failed write says so', async () => {
    const { api, writeText, toast } = setup();
    writeText.mockRejectedValueOnce(new Error('denied'));
    api.copy('text');
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith('Failed to copy to clipboard'));
  });
});

describe('the tab keeps the drawing and the inspection', () => {
  /** One plan view over the tab's memory, as the owner makes one each time Explain shows. */
  const mount = (memory: PlanViewMemory<PlanState>, identity: object, built: PlanModel) => {
    const host = defineController((ctx) =>
      createPlanView(ctx, {
        model: signal<PlanModel | undefined>(built),
        source: signal<PlanSource | undefined>(undefined),
        history: signal<PlanHistoryView | null>(null),
        memory,
        identity: signal<object | undefined>(identity)
      })
    );
    return createTestController(host, {
      deps: { clipboard: { writeText: vi.fn() }, toast: {} } as never,
      props: undefined as never
    });
  };

  it('brings back Time, the selection, the zoom and the filter after JSON and back', () => {
    const memory = createPlanViewMemory<PlanState>();
    const result = {};
    const first = mount(memory, result, capturedModel('pg18-hashbatches'));
    first.api.setShape('time');
    first.api.select('0.0', true);
    first.api.zoomTo('0.0');
    first.api.setFilter('Seq');
    first.dispose();
    // The same result, its model built again from the same document.
    const again = mount(memory, result, capturedModel('pg18-hashbatches'));
    expect(again.api.shape.peek()).toBe('time');
    expect(again.api.selectedId.peek()).toBe('0.0');
    expect(again.api.panelOpen.peek()).toBe(true);
    expect(again.api.zoomId.peek()).toBe('0.0');
    expect(again.api.filter.peek()).toBe('Seq');
  });

  it('starts a new result fresh, and keeps the drawing for it', () => {
    const memory = createPlanViewMemory<PlanState>();
    const first = mount(memory, {}, capturedModel('pg18-hashbatches'));
    first.api.setShape('time');
    first.api.select('0.0', true);
    first.dispose();
    const other = mount(memory, {}, capturedModel('pg18-hashbatches'));
    expect(other.api.shape.peek()).toBe('time');
    expect(other.api.selectedId.peek()).toBeNull();
  });
});

describe('a group in the Time view', () => {
  it('zooms a group to its parent, where its members are drawn', () => {
    const scan = (i: number) =>
      node('Seq Scan', { totalMs: 0.01, loops: 1 }, [], {
        relation: `analytics.events_p${String(i).padStart(2, '0')}`
      });
    const plan = model(
      node(
        'Append',
        { totalMs: 1, loops: 1 },
        Array.from({ length: 6 }, (_, i) => scan(i + 1))
      )
    );
    const { api } = setup(plan);
    const groupId = [...api.groups.peek().keys()][0] ?? '';
    expect(groupId).toMatch(/^group:/);
    api.zoomTo(groupId);
    expect(api.zoomId.peek()).toBe('0');
  });
});
