/**
 * The step panel says a fact one time: a step with a finding drops its generic description, a body
 * sentence that only says the title is not drawn, and a long condition sits in a closed section
 * named by its label. The panel is shared, so this holds for every engine.
 */
import { PlanNodePanel } from '@renderer/results/views/explainView/components/planNodePanel';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanNode } from '@shared/providers/plan/planModel';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

const node = (over: Partial<PlanNode> = {}): PlanNode => ({
  id: '0',
  kind: 'COLLSCAN',
  description: 'Reads the documents of the collection in their stored order, with no index.',
  relation: 'shop.sales',
  children: [],
  metrics: { rowsActual: 572, rowsRead: 4000 },
  conditions: [{ role: 'filter', label: 'Filter', text: '{"note":{"$eq":"x"}}' }],
  extras: [],
  approximate: false,
  ...over
});

const scan: PlanFinding = {
  ruleId: 'mg.collscan',
  type: 'info',
  nodeId: '0',
  title: 'COLLSCAN examined 4,000 documents of shop.sales and returned 572',
  text: 'No index of the collection serves the filter. It returned 14% of them.',
  weight: 0,
  actions: [
    {
      kind: 'ddl',
      label: 'Copy index',
      sql: `db.collection('sales').createIndex({"note":1})`,
      createIndex: { collection: 'sales', keys: { note: 1 } }
    }
  ]
};

describe('the step panel', () => {
  it('drops the generic description when a finding of the step says more', () => {
    const { rerender } = render(
      <PlanNodePanel node={node()} findings={[]} onCopySql={vi.fn()} engine="mongodb" />
    );
    expect(screen.getByText(/in their stored order/)).toBeInTheDocument();
    rerender(
      <PlanNodePanel node={node()} findings={[scan]} onCopySql={vi.fn()} engine="mongodb" />
    );
    expect(screen.queryByText(/in their stored order/)).toBeNull();
    expect(screen.getByTestId('plan-finding-body')).toHaveTextContent(
      'No index of the collection serves the filter. It returned 14% of them.'
    );
  });

  it('draws no body that only says the title', () => {
    const same = { ...scan, text: 'COLLSCAN examined 4,000 documents of shop.sales.' };
    render(<PlanNodePanel node={node()} findings={[same]} onCopySql={vi.fn()} engine="mongodb" />);
    expect(screen.queryByTestId('plan-finding-body')).toBeNull();
  });

  it('puts a long condition in a closed section named by its label, and keeps a short one open', () => {
    const bounds = Array.from({ length: 80 }, (_, i) => `["v${i}", "v${i}"]`).join(', ');
    render(
      <PlanNodePanel
        node={node({
          kind: 'IXSCAN',
          conditions: [
            { role: 'index', label: 'Bounds of region', text: bounds },
            { role: 'index', label: 'Key pattern', text: '{"region":1}' }
          ]
        })}
        findings={[]}
        onCopySql={vi.fn()}
        engine="mongodb"
      />
    );
    // A closed section is a full-width row button.
    const closed = screen.getByRole('button', { name: /Bounds of region/ });
    expect(closed).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/v79/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Key pattern' })).toBeNull();
    // The short condition shows in the shell's style, with a copy button that has a name.
    expect(screen.getByText('Key pattern').nextElementSibling?.textContent).toContain(
      '{ region: 1 }'
    );
    expect(screen.getByRole('button', { name: 'Copy Key pattern' })).toBeInTheDocument();
    fireEvent.click(closed);
    expect(closed).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/v79/)).toBeInTheDocument();
  });
});
