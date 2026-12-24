import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import { gridColumnsOf, headerOf } from './planGridCells';

/** One row of the legend: a term, then what it means. */
export interface LegendRow {
  term: string;
  meaning: string;
  /** The row's term is a finding mark, drawn as the mark with `term` as its name. */
  mark?: PlanFinding['type'];
  /** The row's term is drawn in a colour role: one row for each role. */
  role?: 'heat' | 'bad' | 'name';
}

/**
 * The rows of "How to read this plan": one for each column the plan can
 * show, with the column heading's own tooltip so the words have one source, then the signs of the
 * table and how to read the tree.
 */
export function legendRows(plan: PlanViewController): LegendRow[] {
  const { columns } = plan;
  const compared = plan.compare !== null;
  const rows: LegendRow[] = [];
  for (const column of gridColumnsOf(columns, 'wide', compared)) {
    if (column === 'node') continue;
    const { label, tip } = headerOf(column, columns, compared);
    if (tip && !rows.some((row) => row.term === label)) rows.push({ term: label, meaning: tip });
  }
  if (rows.some((row) => row.term === 'Share')) {
    rows.push({ term: 'The bar', meaning: "The step's share, by its length." });
  }
  if (columns.measure === 'time' && !rows.some((row) => row.meaning.includes('~'))) {
    rows.push({ term: '~', meaning: 'The time is about right only.' });
  }
  // Only PostgreSQL counts a step's loops, so only its plan shows "never ran".
  if (columns.measure === 'time' && plan.summary.engine === 'postgresql') {
    rows.push({ term: 'never ran', meaning: 'The step did not run in this plan.' });
  }
  if (plan.shape === 'time') {
    rows.push(
      {
        term: 'Width',
        meaning:
          "A step's time with the steps under it, or the planner's cost when no step was timed. Left to right is plan order, not run order."
      },
      // The key of two fills over the axis says the same in two words.
      {
        term: 'Own time',
        meaning: "The filled part at the left of a bar: the step's own time. Its label sits on it."
      },
      {
        term: 'Steps under it',
        meaning:
          'The quiet part after it: the time of the steps under the step, drawn in the row below.'
      },
      {
        term: 'N steps',
        meaning: 'A chain of steps with no own time, as one bar. A click or Down opens it.'
      },
      {
        term: 'Zoom',
        meaning: 'z or a double click makes a step the full width; Escape zooms out.'
      }
    );
  }
  // One row for each colour role, drawn with its colour. Most of the plan stays neutral.
  if (columns.measure === 'time' || columns.measure === 'cost') {
    rows.push({
      term: 'Hot',
      role: 'heat',
      meaning:
        "Three greys by a step's own share: a step with half or more of the plan's time, or of its cost when nothing ran, takes the strongest; from 10% its fill is warm. A grey says where the time went, not that it is a problem."
    });
  }
  rows.push(
    {
      term: 'Problem',
      role: 'bad',
      meaning: 'A name or a number a rule found a problem in, in amber, as the warning mark.'
    },
    { term: 'Name', role: 'name', meaning: 'A table, a collection or an index of the query.' },
    {
      term: 'Access line',
      meaning:
        'How the plan reads each table: method, table, index. A direct index read has a check, a read a warning names has the warning mark.'
    }
  );
  rows.push(
    { term: 'Warning', mark: 'warning', meaning: 'A problem the plan shows.' },
    { term: 'Note', mark: 'info', meaning: 'Something to look at.' },
    { term: 'Good sign', mark: 'success', meaning: 'Something the plan does well.' },
    {
      term: 'The tree',
      meaning:
        'A step reads rows from the steps under it. The engine can go back and forth between them.'
    }
  );
  return rows;
}
