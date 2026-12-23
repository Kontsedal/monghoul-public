/**
 * The plan view's copies: the plan as plain text for a ticket or a
 * chat, and as Markdown with the statement, the readout, the tree and the findings. Pure. Every
 * number comes from `planFormat.ts`, so a copy says what the table says. With a compare on,
 * each line holds the baseline's numbers too, and the copy lists the gone steps and the notes.
 */

import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanModel, PlanNode } from '@shared/providers/plan/planModel';
import { measureBeforeValue, type PlanCompare, rowsBeforeValue } from './planCompare';
import {
  candidateNote,
  countText,
  factorText,
  joinWords,
  modeWords,
  msText,
  nodeTitle,
  ofText,
  planReadout,
  ratioText,
  runNote,
  shareText,
  tableNodesOf,
  tableRootsOf
} from './planFormat';
import {
  examinedRatio,
  type PlanColumns,
  planColumnsOf,
  shareOf,
  visiblePlanRows
} from './planTable';

/** The widest name column of a text tree; a longer name keeps its width and pushes its numbers. */
const NAME_WIDTH_MAX = 56;

/** A node's name in a tree line: its title, and its join type in words. */
function lineName(node: PlanNode): string {
  const join = joinWords(node.joinType);
  return join ? `${nodeTitle(node)}, ${join}` : nodeTitle(node);
}

/** The numbers of a node's tree line, by the table's columns, with the baseline's when given. */
function lineNumbers(node: PlanNode, columns: PlanColumns, compare?: PlanCompare): string[] {
  const { metrics } = node;
  const out: string[] = [];
  // With a compare on, a number says the older plan's first, labelled, as the table and the
  // readout do: `rows previous 1,032, current 1,032`. A new step says "(new)".
  const pair = (name: string, previous: string, current: string) => {
    if (previous === 'new') out.push(`${name} ${current}`, '(new)');
    else if (previous === '' || previous === 'never ran') out.push(`${name} ${current}`);
    else out.push(`${name} previous ${previous}, current ${current}`);
  };
  if (metrics.loops === 0) {
    out.push('never ran');
  } else if (columns.measure === 'time' && metrics.selfMs !== undefined) {
    const about = node.approximate ? '~' : '';
    const share = shareOf(node);
    const previous = compare ? measureBeforeValue(node, compare, columns) : '';
    pair(
      'self',
      previous && previous !== 'new' && previous !== 'never ran' ? `${previous} ms` : previous,
      `${about}${msText(metrics.selfMs)} ms`
    );
    if (share !== undefined) out.push(shareText(share));
  } else if (columns.measure === 'cost' && metrics.costSelf !== undefined) {
    pair(
      'cost',
      compare ? measureBeforeValue(node, compare, columns) : '',
      countText(metrics.costSelf)
    );
    const share = shareOf(node);
    if (share !== undefined) out.push(shareText(share));
  } else if (columns.measure === 'granules' && metrics.granules) {
    pair(
      'granules',
      compare ? measureBeforeValue(node, compare, columns) : '',
      ofText(metrics.granules)
    );
  }
  if (columns.rows === 'actual' && metrics.rowsActual !== undefined) {
    pair(
      columns.mongodb ? 'returned' : 'rows',
      compare ? rowsBeforeValue(node, compare, columns) : '',
      countText(metrics.rowsActual)
    );
  }
  // MongoDB's documents and keys a stage examined.
  if (columns.mongodb && metrics.rowsRead !== undefined) {
    const ratio = examinedRatio(node);
    out.push(`examined ${countText(metrics.rowsRead)}${ratio ? ` ${ratioText(ratio)}` : ''}`);
  }
  if (columns.mongodb && metrics.keysRead !== undefined) {
    out.push(`keys ${countText(metrics.keysRead)}`);
  }
  if (metrics.rowsEstimated !== undefined && columns.rows !== null) {
    const factor = factorText(metrics.misestimate);
    out.push(
      `${columns.rows === 'actual' ? 'est.' : 'est. rows'} ${countText(metrics.rowsEstimated)}${
        factor ? ` ${factor}` : ''
      }`
    );
  }
  if (columns.loops && metrics.loops !== undefined) out.push(`loops ${countText(metrics.loops)}`);
  return out;
}

/** The plan as an indented tree, every node open, one line each. */
export function planTreeText(
  model: PlanModel,
  findings: readonly PlanFinding[] = [],
  compare?: PlanCompare
): string {
  const roots = tableRootsOf(model);
  const columns = planColumnsOf(tableNodesOf(model), model.summary.engine);
  const rows = visiblePlanRows(roots, new Set(), '');
  const flagged = new Set(
    findings.filter((f) => f.type === 'warning' && f.nodeId).map((f) => f.nodeId)
  );
  const names = rows.map(
    (row) => `${'  '.repeat(row.depth)}${row.depth > 0 ? '-> ' : ''}${lineName(row.node)}`
  );
  const width = Math.min(NAME_WIDTH_MAX, Math.max(...names.map((name) => name.length)));
  return rows
    .map((row, i) => {
      const numbers = lineNumbers(row.node, columns, compare);
      const mark = flagged.has(row.node.id) ? '  (!)' : '';
      const name = names[i] as string;
      return numbers.length > 0
        ? `${name.padEnd(width)}  ${numbers.join('  ')}${mark}`
        : `${name}${mark}`;
    })
    .join('\n');
}

/** The title of the node a finding names, or `undefined`. */
function findingNode(model: PlanModel, finding: PlanFinding): string | undefined {
  if (!finding.nodeId) return undefined;
  const node = tableNodesOf(model).find((n) => n.id === finding.nodeId);
  return node ? nodeTitle(node) : undefined;
}

const TYPE_WORD: Record<PlanFinding['type'], string> = {
  warning: 'Warning',
  info: 'Note',
  success: 'Good'
};

/** The plan's title words: `Plan (ANALYZE · BUFFERS)`, or `Plan` when the mode adds no fact. */
function titleOf(model: PlanModel): string {
  const words = modeWords(model.summary);
  return words ? `Plan (${words})` : 'Plan';
}

/** The lines a compare adds after the tree: the gone steps, the baseline, and the notes. */
function compareLines(compare: PlanCompare | undefined, baseline: string | undefined): string[] {
  if (!compare) return [];
  const lines = [`Compared with ${baseline ?? 'an older plan'}.`];
  if (compare.gone.length > 0) lines.push(`Gone: ${compare.gone.map(nodeTitle).join(', ')}`);
  lines.push(...compare.notes);
  return lines;
}

/** What a copy holds besides the plan: the compare and the baseline's words. */
export interface PlanCopyCompare {
  compare: PlanCompare;
  /** The baseline's words: `plan 1 of 3, 14:02`. */
  baseline: string;
}

/** The plan as plain text: the mode, the readout, the tree and the findings. */
export function planAsText(
  model: PlanModel,
  findings: readonly PlanFinding[],
  versus?: PlanCopyCompare
): string {
  const readout = (versus?.compare.readout ?? planReadout(model))
    .map((item) => `${item.label} ${item.value}`)
    .join(' · ');
  const lines = [`${titleOf(model)}. ${runNote(model.summary)}`];
  if (readout) lines.push(readout);
  lines.push('', planTreeText(model, findings, versus?.compare));
  const more = compareLines(versus?.compare, versus?.baseline);
  if (more.length > 0) lines.push('', ...more);
  if (findings.length > 0) {
    lines.push('', 'Findings:');
    for (const finding of findings) {
      const node = findingNode(model, finding);
      lines.push(`- ${TYPE_WORD[finding.type]}: ${finding.title}${node ? ` (${node})` : ''}`);
      lines.push(`  ${finding.text}`);
      for (const action of finding.actions) {
        // A statement with its note, and advice with no statement as its words.
        lines.push(action.sql ? `  ${action.label}: ${action.sql}` : `  ${action.label}.`);
        if (action.sql && action.note) lines.push(`  ${action.note}`);
        const candidate = candidateNote(finding.ruleId, action);
        if (candidate) lines.push(`  ${candidate}`);
      }
    }
  }
  return lines.join('\n');
}

/** A Markdown table cell: a pipe would end the cell. */
const cell = (text: string) => text.replace(/\|/g, '\\|');

/** A fence longer than any run of backticks in the text, so the text cannot close it. */
function fenceOf(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  return '`'.repeat(Math.max(3, longest + 1));
}

function fenced(text: string, language: string): string {
  const fence = fenceOf(text);
  return `${fence}${language}\n${text}\n${fence}`;
}

/**
 * The plan as Markdown: the statement when it is known, the readout as a table, the tree in a
 * code block, and the findings with the statements they offer.
 */
export function planAsMarkdown(
  model: PlanModel,
  findings: readonly PlanFinding[],
  statement?: string,
  versus?: PlanCopyCompare
): string {
  const parts = [`### ${titleOf(model)}`, '', runNote(model.summary)];
  // A MongoDB query is JavaScript, and its index commands too.
  const language = model.summary.engine === 'mongodb' ? 'javascript' : 'sql';
  if (statement?.trim()) parts.push('', fenced(statement.trim(), language));
  const readout = versus?.compare.readout ?? planReadout(model);
  if (readout.length > 0) {
    parts.push(
      '',
      `| ${readout.map((item) => cell(item.label)).join(' | ')} |`,
      `| ${readout.map(() => '---:').join(' | ')} |`,
      `| ${readout.map((item) => cell(item.value)).join(' | ')} |`
    );
  }
  parts.push('', fenced(planTreeText(model, findings, versus?.compare), 'text'));
  const more = compareLines(versus?.compare, versus?.baseline);
  if (more.length > 0) parts.push('', ...more);
  if (findings.length > 0) {
    parts.push('', '#### Findings', '');
    for (const finding of findings) {
      const node = findingNode(model, finding);
      parts.push(
        `- **${TYPE_WORD[finding.type]}: ${finding.title}**${node ? ` (${node})` : ''}. ${finding.text}`
      );
      for (const action of finding.actions) {
        if (!action.sql) {
          parts.push(`  - ${action.label}.`);
          continue;
        }
        const block = fenced(action.sql, language)
          .split('\n')
          .map((line) => `  ${line}`)
          .join('\n');
        parts.push(`  ${action.label}:`, block);
        if (action.note) parts.push(`  ${action.note}`);
        const candidate = candidateNote(finding.ruleId, action);
        if (candidate) parts.push(`  ${candidate}`);
      }
    }
  }
  return parts.join('\n');
}
