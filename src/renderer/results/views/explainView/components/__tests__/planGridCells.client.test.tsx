import {
  Cell,
  type Column,
  gridColumnsOf,
  headerOf
} from '@renderer/results/views/explainView/components/planGridCells';
import type { PlanColumns, PlanRow } from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanMetrics } from '@shared/providers/plan/planModel';
import { render } from '@testing-library/react';
import { node } from '@tests/helpers/client/planFixtures';
import { describe, expect, it } from 'vitest';

/**
 * The plan grid's columns and cells where a plan gives part of its numbers: a column the plan has
 * no number for is not shown, and a cell with no number is empty, never a made-up 0.
 */

const TIME: PlanColumns = { measure: 'time', rows: 'actual', estimate: true, loops: true };
const NONE: PlanColumns = { measure: 'none', rows: 'actual', estimate: false, loops: true };

function cellText(
  column: Column,
  metrics: PlanMetrics,
  options: { columns?: PlanColumns; gone?: boolean } = {}
): string {
  const row: PlanRow = {
    node: node('Seq Scan', metrics),
    depth: 0,
    parentId: null,
    expandable: false,
    expanded: false,
    hidden: 0,
    dimmed: false,
    match: false,
    ...(options.gone ? { gone: true } : {})
  };
  const { container, unmount } = render(
    <Cell
      column={column}
      row={row}
      columns={options.columns ?? TIME}
      findings={[]}
      onToggle={() => {}}
      describe={false}
      compare={null}
    />
  );
  const text = container.textContent ?? '';
  unmount();
  return text;
}

describe('the columns a plan with part of its numbers shows', () => {
  it('a narrow plan with no measure shows its rows, and no measure or share column', () => {
    expect(gridColumnsOf(NONE, 'narrow', false, false, false, 480)).toEqual(['node', 'rows']);
  });

  it('a narrow plan of granules shows the granules, and no share: nothing ran', () => {
    const granules: PlanColumns = {
      measure: 'granules',
      rows: null,
      estimate: false,
      loops: false
    };
    expect(gridColumnsOf(granules, 'narrow', false, false, false, 480)).toEqual([
      'node',
      'measure'
    ]);
  });

  it('a compare of plans with no measure pairs the rows, and shows the loops from the middle tier', () => {
    expect(gridColumnsOf(NONE, 'middle', true)).toEqual(['node', 'rowsBefore', 'rows', 'loops']);
    expect(gridColumnsOf(NONE, 'narrow', true)).toEqual(['node', 'rowsBefore', 'rows']);
  });

  it('a compare of MongoDB plans shows the documents examined from the middle tier', () => {
    const mongodb: PlanColumns = { ...TIME, mongodb: { examined: true, keys: true } };
    expect(gridColumnsOf(mongodb, 'middle', true)).toEqual([
      'node',
      'measureBefore',
      'measure',
      'rowsBefore',
      'rows',
      'examined'
    ]);
    expect(gridColumnsOf(mongodb, 'narrow', true)).not.toContain('examined');
  });

  it("names the measure by what the plan measured: time, the planner's cost, or granules", () => {
    expect(headerOf('measure', TIME).label).toBe('Self time, ms');
    expect(headerOf('measure', { ...TIME, measure: 'cost' })).toMatchObject({
      label: 'Self cost',
      tip: expect.stringContaining('It is no time: nothing ran.')
    });
    expect(headerOf('measure', { ...TIME, measure: 'granules' }).label).toBe('Granules');
  });
});

describe('a cell with no number is empty, never 0', () => {
  it('a step with no own time and no share has empty cells', () => {
    expect(cellText('measure', {})).toBe('');
    expect(cellText('sharePct', {})).toBe('');
    expect(cellText('loops', {})).toBe('');
    expect(cellText('keys', {})).toBe('');
    expect(cellText('examined', {})).toBe('');
    expect(cellText('estimate', {})).toBe('');
  });

  it('a step that never ran says so, and shows no share', () => {
    expect(cellText('measure', { loops: 0, selfMs: 0 })).toBe('never ran');
    expect(cellText('sharePct', { loops: 0, selfMs: 0, share: 0 })).toBe('');
  });

  it('a plan with no time shows the cost, and a granules plan its selected granules', () => {
    const cost = { ...TIME, measure: 'cost' } as PlanColumns;
    expect(cellText('measure', { costSelf: 1234 }, { columns: cost })).toBe('1,234');
    expect(cellText('measure', {}, { columns: cost })).toBe('');
    const granules = { ...TIME, measure: 'granules' } as PlanColumns;
    expect(
      cellText('measure', { granules: { selected: 3, total: 40 } }, { columns: granules })
    ).toMatch(/3.*40/);
    expect(cellText('measure', {}, { columns: granules })).toBe('');
  });

  it('a step gone from the new plan shows its old numbers in Previous only, and empty where it had none', () => {
    expect(cellText('measure', { selfMs: 4 }, { gone: true })).toBe('');
    expect(cellText('measureBefore', { selfMs: 4 }, { gone: true })).toMatch(/^4/);
    expect(cellText('measureBefore', {}, { gone: true })).toBe('');
    expect(cellText('rowsBefore', { rowsActual: 12 }, { gone: true })).toBe('12');
    expect(cellText('rowsBefore', {}, { gone: true })).toBe('');
    const estimate = { ...TIME, rows: 'estimate', measure: 'cost' } as PlanColumns;
    expect(cellText('rowsBefore', { rowsEstimated: 7 }, { gone: true, columns: estimate })).toBe(
      '7'
    );
    expect(cellText('measureBefore', { costSelf: 50 }, { gone: true, columns: estimate })).toBe(
      '50'
    );
    expect(cellText('measureBefore', {}, { gone: true, columns: estimate })).toBe('');
  });
});
