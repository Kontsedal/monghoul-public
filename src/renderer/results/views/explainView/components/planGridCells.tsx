import type { Heat, StepColors } from '@renderer/results/views/explainView/planModel/planColor';
import {
  measureBeforeValue,
  type PlanCompare,
  rowsBeforeValue
} from '@renderer/results/views/explainView/planModel/planCompare';
import {
  approxMsText,
  countText,
  examinedSentence,
  joinWords,
  misestimateAsideOf,
  misestimateSentence,
  msText,
  nodeTitle,
  ofText,
  ratioText,
  shareText
} from '@renderer/results/views/explainView/planModel/planFormat';
import { isGroupId } from '@renderer/results/views/explainView/planModel/planGroups';
import {
  examinedRatio,
  type PlanColumns,
  type PlanRow,
  quietCount,
  quietShare,
  shareOf,
  stepPartsShown
} from '@renderer/results/views/explainView/planModel/planTable';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type React from 'react';
import { MdChevronRight, MdExpandMore } from 'react-icons/md';
import { FINDING_WORD, FindingMark } from './planFindingsStrip';
import { HEAT_FILL, HOT_TEXT, TONE_TEXT } from './planTones';

/**
 * The cells and the columns of the plan's tree-table. The columns come in the spec's
 * order: Step, the measure, Share, Rows, Est. rows, Loops, then MongoDB's counts. A step's finding
 * mark sits in the Step cell beside its name. A compare puts the older plan's number beside the
 * current one under one heading.
 */

/** The table's width tiers: all columns, the main ones, or the step and its share. */
export type PlanTier = 'wide' | 'middle' | 'narrow';

export type Column =
  | 'node'
  | 'measure'
  | 'measureBefore'
  | 'share'
  | 'shareBar'
  | 'rows'
  | 'rowsBefore'
  | 'estimate'
  | 'loops'
  | 'examined'
  | 'keys'
  | 'total'
  | 'sharePct';

/** Under this table width a narrow table keeps the step and its measure only. */
export const PLAN_SMALL_PX = 400;

/**
 * The columns a tier shows of the plan's columns. A compare adds the older plan's measure
 * and rows; below the wide tier `compareColumnsOf` picks them. A plan with no measure has no
 * Previous measure, and shows its loops from the middle tier, because rows and loops are then
 * all it measured. There is no What it does column (the row says its key detail), and as the
 * table narrows the columns drop in one order: Total (under 900 px, `roomy`), Est. rows (the
 * middle tier), the share bar, which keeps its percent (the narrow tier), then Rows (under
 * `PLAN_SMALL_PX`). Step and the measure stay to the last.
 */
export function gridColumnsOf(
  columns: PlanColumns,
  tier: PlanTier,
  compared = false,
  /** The table is 900 px or wider: Total shows after the measure. */
  roomy = true,
  /** A table under `TINY_COMPARE_PX`: a compare keeps the Current measure only. */
  tiny = false,
  /** The table's width in px; 0 is a box not measured yet. */
  px = 0
): Column[] {
  if (compared && tier !== 'wide') return compareColumnsOf(columns, tier, tiny);
  const shared = columns.measure === 'time' || columns.measure === 'cost';
  const out: Column[] = ['node'];
  if (tier === 'narrow') {
    if (columns.measure !== 'none') out.push('measure');
    if (px > 0 && px < PLAN_SMALL_PX) return out;
    if (shared) out.push('sharePct');
    if (columns.rows) out.push('rows');
  } else {
    // Previous before Current, the order of the readout's arrow.
    if (compared && columns.measure !== 'none') out.push('measureBefore');
    if (columns.measure !== 'none') out.push('measure');
    if (tier === 'wide' && roomy && !compared && columns.measure === 'time') out.push('total');
    if (shared) out.push(tier === 'wide' ? 'share' : 'shareBar');
    if (compared && columns.rows) out.push('rowsBefore');
    if (columns.rows) out.push('rows');
    if (tier === 'wide' && columns.estimate) out.push('estimate');
    if ((tier === 'wide' || columns.measure === 'none') && columns.loops) out.push('loops');
    // MongoDB's documents examined from the middle tier, and its keys in the wide tier.
    if (columns.mongodb?.examined) out.push('examined');
    if (tier === 'wide' && columns.mongodb?.keys) out.push('keys');
  }
  return out;
}

/**
 * The columns of a compare in a tier that cannot hold them all: the compared numbers stay, so
 * Share goes first, then Est. rows, then the Rows pair. The middle tier keeps the measure pair and
 * the Rows pair; the narrow tier keeps the measure pair only, or the Rows pair for a plan with no
 * measure.
 */
function compareColumnsOf(columns: PlanColumns, tier: PlanTier, tiny = false): Column[] {
  const out: Column[] = ['node'];
  const measured = columns.measure !== 'none';
  // Under 300 px the pair would leave the Step column a few pixels; the readout above says the
  // change.
  if (tiny && measured) return ['node', 'measure'];
  if (measured) out.push('measureBefore', 'measure');
  if (columns.rows && (tier === 'middle' || !measured)) out.push('rowsBefore', 'rows');
  if (tier === 'middle' && !measured && columns.loops) out.push('loops');
  if (tier === 'middle' && columns.mongodb?.examined) out.push('examined');
  return out;
}

/**
 * The columns' widths. The step column grows to `NODE_MAX` and no further, and a last track takes
 * the room left, so the numbers stay near the names in a wide box. The share is a 6px bar
 * and its percent in 112px, or a shorter bar in the middle and narrow tiers.
 */
const NODE_MAX = '28rem';
const WIDTH: Record<Column, string> = {
  node: `minmax(0, ${NODE_MAX})`,
  measure: '5.5rem',
  measureBefore: '5.5rem',
  share: '7rem',
  shareBar: '5rem',
  rows: '4.5rem',
  rowsBefore: '4.5rem',
  estimate: '8.5rem',
  loops: '2.75rem',
  examined: '8.5rem',
  keys: '4.5rem',
  total: '5.5rem',
  sharePct: '2.75rem'
};

/**
 * The measure pair of a narrow compare: 3.75rem each is the least at which the numbers and
 * "Previous" still fit, and it leaves the Step column about 70 px in a 250 px plan.
 */
const COMPACT: Partial<Record<Column, string>> = { measure: '3.75rem', measureBefore: '3.75rem' };

/** The grid's template: the shown columns, then the track that takes the room left. */
export const templateOf = (shown: readonly Column[], compact = false): string =>
  `${shown.map((column) => (compact ? COMPACT[column] : undefined) ?? WIDTH[column]).join(' ')} minmax(0, 1fr)`;

/** The heading of the plan's measure, with its unit: `Self time, ms`. */
function measureHeading(columns: PlanColumns): { label: string; tip: string } {
  if (columns.measure === 'time' && columns.mongodb) {
    return {
      label: 'Self time, ms',
      tip: "The stage's time in ms less the time of the stages under it. MongoDB gives each stage an estimate, so each time is about right only (~)."
    };
  }
  if (columns.measure === 'time') {
    return {
      label: 'Self time, ms',
      tip: 'The time in ms of the step less the time of the steps under it. A ~ marks a time that is about right only, near parallel workers or a subplan.'
    };
  }
  if (columns.measure === 'cost') {
    return {
      label: 'Self cost',
      tip: "The planner's cost of the step less the cost of the steps under it, in its own units. It is no time: nothing ran."
    };
  }
  return {
    label: 'Granules',
    tip: "The granules the indexes selected, of the table's granules. It is the plan's selection: nothing ran."
  };
}

/** The heading of the Rows column, in the engine's words. */
function rowsHeading(columns: PlanColumns): { label: string; tip: string } {
  if (columns.mongodb && columns.rows === 'actual') {
    return { label: 'Returned', tip: 'The documents the stage returned.' };
  }
  return columns.rows === 'actual'
    ? { label: 'Rows', tip: 'The rows the step returned, over all its loops.' }
    : { label: 'Est. rows', tip: 'The rows the planner expects the step to return.' };
}

/** The column a compare pairs with each column: the current number and the older plan's. */
const PAIR: Partial<Record<Column, Column>> = {
  measure: 'measureBefore',
  measureBefore: 'measure',
  rows: 'rowsBefore',
  rowsBefore: 'rows'
};

/**
 * The words above a pair of columns that a compare groups: the metric, and under
 * it Current and Previous. `undefined` for a column with no pair among the shown columns: it keeps
 * its own heading, as Rows does in the middle tier.
 */
export function groupOf(
  column: Column,
  columns: PlanColumns,
  shown: readonly Column[]
): string | undefined {
  const pair = PAIR[column];
  if (pair === undefined || !shown.includes(pair)) return undefined;
  if (column === 'measure' || column === 'measureBefore') return measureHeading(columns).label;
  return rowsHeading(columns).label;
}

/** The header's words and its tip, by the plan's columns; `paired` is a compare's pair. */
export function headerOf(
  column: Column,
  columns: PlanColumns,
  paired = false
): { label: string; tip?: string } {
  switch (column) {
    case 'node':
      return { label: 'Step' };
    case 'total':
      return {
        label: 'Total, ms',
        tip: "The step's time in ms with the steps under it. A ~ marks a time that is about right only."
      };
    case 'measure':
      return paired
        ? { label: 'Current', tip: measureHeading(columns).tip }
        : measureHeading(columns);
    case 'share':
    case 'shareBar':
    case 'sharePct':
      return {
        label: 'Share',
        tip: columns.mongodb?.merge
          ? "The step's share of the shards' measured time: the merge part has no numbers."
          : columns.measure === 'time'
            ? "The step's share of the steps' own time."
            : "The step's share of the plan's cost."
      };
    case 'rows':
      return paired && columns.rows !== null
        ? { label: 'Current', tip: rowsHeading(columns).tip }
        : rowsHeading(columns);
    case 'examined':
      return {
        label: 'Examined',
        tip: 'The documents the stage read, and how many it read for each one it returned when that is more than one.'
      };
    case 'keys':
      return { label: 'Keys', tip: 'The index keys the stage read.' };
    case 'estimate':
      return {
        label: 'Est. rows',
        tip: "The planner's estimate of the rows, and how far it was from the actual rows of one loop: under means more rows came than it expected."
      };
    case 'loops':
      return { label: 'Loops', tip: 'How many times the step ran.' };
    case 'measureBefore':
      return {
        label: 'Previous',
        tip: 'The number in the older plan. A step tagged "new" has none.'
      };
    case 'rowsBefore':
      return { label: 'Previous', tip: "The step's rows in the older plan." };
  }
}

/**
 * The plan's ground: the tab that holds the plan sets `--plan-ground` where it sets its
 * own ground, as a SQL tab's result area does. A MongoDB tab sets none and gets the background
 * token. The plan section and the step panel's sticky header paint it, so a theme switch and a
 * custom theme reach both with no script.
 */
export const PLAN_GROUND = 'var(--plan-ground, var(--color-background))';

/**
 * The bar of a share: its length is the amount, and its fill is the step's heat, in the Time view's
 * three levels, quiet under 10%. The track is a hairline in the border
 * colour, because the quiet level sits close to the ground. A candidate plan's bar stays quiet.
 */
export const ShareBar = ({ share, heat = 'cool' }: { share: number | undefined; heat?: Heat }) => (
  <span
    aria-hidden
    className="relative h-1.5 flex-1 min-w-0 rounded-full overflow-hidden"
    style={{ boxShadow: 'inset 0 0 0 1px var(--color-border)' }}
  >
    <span
      className="absolute inset-y-0 left-0 rounded-full"
      style={{
        width: `${Math.max(0, Math.min(1, share ?? 0)) * 100}%`,
        // A row the filter does not match sets `--plan-bar` lighter.
        backgroundColor: HEAT_FILL[heat]
      }}
    />
  </span>
);

/** The words of a closed row: `12 steps inside`. */
const stepsInside = (n: number) => `${countText(n)} ${n === 1 ? 'step' : 'steps'} under it`;

/**
 * The finding a row draws a mark for: a warning before a note. A good sign draws none in a row:
 * its index is green, and a check on every good row would be one more colourless glyph.
 */
export const markOf = (findings: readonly PlanFinding[] | undefined): PlanFinding | undefined =>
  findings?.find((f) => f.type === 'warning') ?? findings?.find((f) => f.type === 'info');

/** A number cell: mono, tabular, right-aligned. */
const NUMERIC =
  'flex items-center justify-end gap-1.5 font-mono text-11 tabular-nums text-right min-w-0';

/**
 * A mouse shortcut for open and close, as the shared Tree's chevron: the row carries
 * `aria-expanded` and the grid's ArrowLeft and ArrowRight do the same, so the button is hidden
 * from a screen reader and takes no tab stop. A leaf keeps the chevron's room, so names align.
 */
function Chevron({ row, onToggle }: { row: PlanRow; onToggle: () => void }) {
  if (!row.expandable) return <span aria-hidden className="w-4 shrink-0 mr-1" />;
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden="true"
      className="flex items-center justify-center w-4 h-4 shrink-0 mr-1 rounded-sm hover:bg-hover"
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      data-testid={`plan-toggle-${row.node.id}`}
    >
      {row.expanded ? (
        <MdExpandMore size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
      ) : (
        <MdChevronRight size={14} style={{ color: 'var(--color-foreground-tertiary)' }} />
      )}
    </button>
  );
}

/** The step cell: the chevron's room, the name in sans, and its identifiers in mono. */
function StepCell({
  row,
  findings,
  onToggle,
  describe,
  detail,
  tag,
  partsPx,
  colors
}: {
  row: PlanRow;
  findings: readonly PlanFinding[];
  onToggle: () => void;
  describe: boolean;
  /** The step's key detail: a join's condition, a sort's keys. */
  detail?: string | undefined;
  /** A compare's tag after the name: `gone` or `new`. */
  tag?: 'gone' | 'new' | undefined;
  /** A small table's step cell width: the parts that would show as stubs drop. */
  partsPx?: number | undefined;
  colors: StepColors | undefined;
}) {
  const { node } = row;
  const join = joinWords(node.joinType);
  // How a read finds its rows (SQLite's), else its index, after the name.
  const access = node.access ?? node.index;
  const relationText = node.relation
    ? `${node.relation}${node.alias && node.alias !== node.relation ? ` ${node.alias}` : ''}`
    : undefined;
  // Under `PLAN_SMALL_PX` a part that would show under 6 characters drops, and the ones after it;
  // the tooltip and the panel keep them.
  const parts = [relationText, access, join, detail];
  const present = parts.filter((part): part is string => !!part);
  const room =
    partsPx === undefined ? present.length : stepPartsShown(partsPx, row.depth, node.kind, present);
  const shown = (k: number) => !!parts[k] && present.indexOf(parts[k] as string) < room;
  const mark = markOf(findings);
  const marked = findings.map((f) => `${FINDING_WORD[f.type]}: ${f.title}`).join('\n');
  // The tooltip holds the whole row: the name, the detail and the plain-word sentence.
  const full = [
    [nodeTitle(node), join, detail].filter(Boolean).join(' · '),
    node.description !== node.kind ? node.description : ''
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <div
      className="relative flex items-center min-w-0 h-full"
      // The indent stops at 20% of the cell, so in a narrow plan the chevron, the name's first
      // letters and the mark keep their room. A wider indent runs a deep ClickHouse step past the
      // cell.
      style={{ paddingLeft: `min(${row.depth * 0.75}rem, 20%)` }}
    >
      {/* A faint guide for each level above the step, through the chevrons' centres, so the
          structure does not rest on the indent alone. */}
      {Array.from({ length: row.depth }, (_, level) => (
        <span
          key={level}
          aria-hidden
          className="absolute top-0 bottom-0 w-px pointer-events-none"
          style={{
            left: `calc(min(${level * 0.75}rem, 20%) + 7.5px)`,
            backgroundColor: 'var(--color-border)'
          }}
        />
      ))}
      <Chevron row={row} onToggle={onToggle} />
      <span className="truncate min-w-0" title={full}>
        {/* A scan or a spill a rule found takes the bad tone, beside its mark. */}
        <span
          className={`text-12 font-medium ${row.gone ? 'line-through' : ''}`}
          style={{ color: colors?.name ? TONE_TEXT.bad : 'var(--color-foreground)' }}
          data-tone={colors?.name}
        >
          {node.kind}
        </span>
        {tag && (
          // A step of the older plan that this plan does not have, or a step it adds: a small
          // plain tag, apart from the relation.
          <span
            className="text-10 leading-4 ml-2 px-1 rounded-sm border align-[1px]"
            style={{
              color: 'var(--color-foreground-secondary)',
              borderColor: 'var(--color-border)'
            }}
            data-testid="plan-step-tag"
          >
            {tag}
          </span>
        )}
        {shown(0) && (
          <span
            className="font-mono text-11 ml-2"
            // Neutral in a row: the syntax colour on every row of a large plan would be the
            // loudest colour of a healthy plan. The panel's header draws it.
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {node.relation}
            {node.alias && node.alias !== node.relation ? ` ${node.alias}` : ''}
          </span>
        )}
        {shown(1) && (
          <span
            className="font-mono text-11 ml-2"
            style={{ color: 'var(--color-foreground-secondary)' }}
          >
            {access}
          </span>
        )}
        {shown(2) && (
          <span className="text-12 ml-2" style={{ color: 'var(--color-foreground-secondary)' }}>
            {join}
          </span>
        )}
        {shown(3) && (
          // The key detail in the secondary text, cut with the row's ellipsis; the title has it whole.
          <span
            className="font-mono text-11 ml-2"
            style={{ color: 'var(--color-foreground-secondary)' }}
            data-testid="plan-step-detail"
          >
            {detail}
          </span>
        )}
      </span>
      {describe && node.description && node.description !== node.kind && (
        <span
          className="text-12 ml-2 truncate min-w-0"
          style={{ color: 'var(--color-foreground-secondary)' }}
        >
          {node.description}
        </span>
      )}
      {mark && (
        // The step's finding sits beside its name, so the eye does not cross the numbers to
        // find which step it is about. It keeps its room when the name is cut short.
        <span className="flex items-center shrink-0 ml-1.5" data-testid={`plan-mark-${node.id}`}>
          {/* The glyph and its tooltip are for the eye; a screen reader says the findings one
              time, from the text beside it. */}
          <span className="flex" title={marked} aria-hidden>
            <FindingMark type={mark.type} size={13} decorative />
          </span>
          <span className="sr-only">{marked}</span>
        </span>
      )}
      {!mark && findings.length > 0 && <span className="sr-only">{marked}</span>}
      {/* A group row names its members' count in its name: no "N steps inside". */}
      {row.hidden > 0 && !isGroupId(node.id) && (
        // It gives way to the name in a narrow box, and its title keeps the words.
        <span
          className="ml-2 text-11 truncate min-w-0 shrink-[4]"
          style={{ color: 'var(--color-foreground-secondary)' }}
          title={stepsInside(row.hidden)}
        >
          {stepsInside(row.hidden)}
        </span>
      )}
    </div>
  );
}

/** The share as a bar and its percent, the percent in a fixed room so the bars align. */
function ShareCell({
  share,
  neverRan,
  heat
}: {
  share: number | undefined;
  neverRan: boolean;
  heat: Heat;
}) {
  if (neverRan || share === undefined) return <div className={NUMERIC} />;
  return (
    <div className="flex items-center gap-2 min-w-0">
      <ShareBar share={share} heat={heat} />
      <span
        className="w-9 shrink-0 font-mono text-11 tabular-nums text-right"
        style={quietShare(share) ? SECONDARY : undefined}
      >
        {shareText(share)}
      </span>
    </div>
  );
}

const SECONDARY = { color: 'var(--color-foreground-secondary)' };

/**
 * The words beside a count, as an estimate's factor: they give way first when the column is too
 * narrow for both, and their title keeps them, so a count never runs into the next column.
 */
/** The compact form beside a number; its title says it in words when the words are known. */
const Aside = ({
  text,
  words,
  level
}: {
  text: string;
  words?: string | undefined;
  /** A rule found it: the bad tone, and from the second level the weight too. */
  level?: 1 | 2 | undefined;
}) => (
  <span
    className={`truncate min-w-0 ${level === 2 ? 'font-semibold' : ''}`}
    style={level ? { color: TONE_TEXT.bad } : SECONDARY}
    title={words ?? text}
    data-tone={level ? 'bad' : undefined}
  >
    {text}
  </span>
);

export function Cell({
  column,
  row,
  columns,
  findings,
  onToggle,
  describe,
  detail,
  partsPx,
  compare,
  colors,
  stopped = false
}: {
  column: Column;
  row: PlanRow;
  columns: PlanColumns;
  findings: readonly PlanFinding[];
  onToggle: () => void;
  /** Show the step's description in its step cell: "N more steps" says so there. */
  describe: boolean;
  /** The step's key detail, in the step cell. */
  detail?: string | undefined;
  /** A small table's step cell width, for the parts that fit. */
  partsPx?: number | undefined;
  /** The older plan's numbers, while a compare is on. */
  compare: PlanCompare | null;
  /** The step's colour roles. */
  colors?: StepColors | undefined;
  /** A Limit above the step stopped early: its estimate does not compare. */
  stopped?: boolean;
}): React.JSX.Element {
  const { node } = row;
  const m = node.metrics;
  const neverRan = m.loops === 0;
  // A gone step has its numbers in Previous only: they are the older plan's.
  if (row.gone && column !== 'node' && column !== 'measureBefore' && column !== 'rowsBefore') {
    return <div className={NUMERIC} />;
  }
  if (row.gone && (column === 'measureBefore' || column === 'rowsBefore')) {
    const text =
      column === 'rowsBefore'
        ? (columns.rows === 'actual' ? m.rowsActual : m.rowsEstimated) === undefined
          ? ''
          : countText((columns.rows === 'actual' ? m.rowsActual : m.rowsEstimated) as number)
        : columns.measure === 'time'
          ? m.selfMs === undefined
            ? ''
            : approxMsText(m.selfMs, node.approximate, columns.mongodb !== undefined)
          : m.costSelf === undefined
            ? ''
            : countText(m.costSelf);
    return (
      <div className={NUMERIC} style={SECONDARY}>
        {text}
      </div>
    );
  }
  switch (column) {
    case 'node':
      return (
        <StepCell
          row={row}
          findings={findings}
          onToggle={onToggle}
          describe={describe}
          detail={detail}
          tag={row.gone ? 'gone' : compare?.added.has(node.id) ? 'new' : undefined}
          partsPx={partsPx}
          colors={colors}
        />
      );
    case 'total': {
      // The step with the steps under it.
      if (neverRan || m.totalMs === undefined) return <div className={NUMERIC} />;
      return (
        <div className={NUMERIC} style={SECONDARY}>
          {approxMsText(m.totalMs, node.approximate, columns.mongodb !== undefined)}
        </div>
      );
    }
    case 'sharePct': {
      // A narrow table keeps the share's percent and drops its bar.
      const share = shareOf(node);
      if (neverRan || share === undefined) return <div className={NUMERIC} />;
      return (
        <div className={NUMERIC} style={quietShare(share) ? SECONDARY : undefined}>
          {shareText(share)}
        </div>
      );
    }
    case 'measure': {
      if (columns.measure === 'granules') {
        return <div className={NUMERIC}>{m.granules ? ofText(m.granules) : ''}</div>;
      }
      if (neverRan) {
        return (
          <div className={NUMERIC} style={SECONDARY}>
            never ran
          </div>
        );
      }
      const value =
        columns.measure === 'time'
          ? m.selfMs === undefined
            ? ''
            : approxMsText(m.selfMs, node.approximate, columns.mongodb !== undefined)
          : m.costSelf === undefined
            ? ''
            : countText(m.costSelf);
      // A time that rounds to 0 is a small number: it reads quieter. A compare's
      // change past its threshold, else a hot step's own number, takes its tone.
      const quiet =
        columns.measure === 'time' && m.selfMs !== undefined && Number(msText(m.selfMs)) === 0;
      const style = colors?.change
        ? { color: TONE_TEXT[colors.change] }
        : colors?.heat === 'hot'
          ? HOT_TEXT
          : quiet
            ? SECONDARY
            : undefined;
      return (
        <div
          className={NUMERIC}
          style={style}
          data-tone={colors?.change ?? (colors?.heat === 'hot' ? 'hot' : undefined)}
        >
          {value}
        </div>
      );
    }
    case 'share':
    case 'shareBar':
      return <ShareCell share={shareOf(node)} neverRan={neverRan} heat={colors?.heat ?? 'cool'} />;
    case 'rows': {
      const rows = columns.rows === 'actual' ? m.rowsActual : m.rowsEstimated;
      return (
        <div className={NUMERIC} style={quietCount(rows) ? SECONDARY : undefined}>
          {rows === undefined ? '' : countText(rows)}
        </div>
      );
    }
    case 'estimate': {
      const factor = misestimateAsideOf(m.rowsEstimated, m.rowsActual, m.misestimate, stopped);
      return (
        <div className={NUMERIC}>
          <span className="shrink-0">
            {m.rowsEstimated === undefined ? '' : countText(m.rowsEstimated)}
          </span>
          {factor && (
            <Aside
              text={factor}
              level={colors?.misestimate}
              words={
                stopped
                  ? 'A Limit above stopped early, so the step ran part of its rows and its estimate does not compare'
                  : m.rowsEstimated === undefined || m.rowsActual === undefined
                    ? undefined
                    : misestimateSentence(m.rowsEstimated, m.rowsActual, m.misestimate)
              }
            />
          )}
        </div>
      );
    }
    case 'loops':
      return <div className={NUMERIC}>{m.loops === undefined ? '' : countText(m.loops)}</div>;
    case 'examined': {
      const ratio = examinedRatio(node);
      return (
        <div className={NUMERIC}>
          <span className="shrink-0">{m.rowsRead === undefined ? '' : countText(m.rowsRead)}</span>
          {ratio !== undefined && (
            <Aside
              text={ratioText(ratio)}
              level={colors?.examined ? 1 : undefined}
              words={
                m.rowsRead === undefined || m.rowsActual === undefined
                  ? undefined
                  : examinedSentence(m.rowsRead, m.rowsActual)
              }
            />
          )}
        </div>
      );
    }
    case 'keys':
      return <div className={NUMERIC}>{m.keysRead === undefined ? '' : countText(m.keysRead)}</div>;
    case 'measureBefore':
    case 'rowsBefore': {
      const text = !compare
        ? ''
        : column === 'measureBefore'
          ? // A new step says "new" in its tag after the name, one time.
            measureBeforeValue(node, compare, columns).replace(/^new$/, '')
          : rowsBeforeValue(node, compare, columns);
      return (
        <div className={NUMERIC} style={SECONDARY}>
          <span className="truncate" title={text || undefined}>
            {text}
          </span>
        </div>
      );
    }
  }
}
