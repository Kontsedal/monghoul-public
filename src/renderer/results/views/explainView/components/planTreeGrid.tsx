import { InfoTip } from '@renderer/components/infoTip';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import type { PlanColumns, PlanRow } from '@renderer/results/views/explainView/planModel/planTable';
import { MORE_STEPS } from '@shared/providers/plan/planDepth';
import { planDetailOf } from '@shared/providers/plan/planDetail';
import type { PlanNode } from '@shared/providers/plan/planModel';
import type React from 'react';
import { memo, useId, useRef } from 'react';
import {
  Cell,
  type Column,
  gridColumnsOf,
  groupOf,
  headerOf,
  PLAN_SMALL_PX,
  type PlanTier,
  templateOf
} from './planGridCells';
import { rowStyleOf } from './planRowStyles';

export type { PlanTier } from './planGridCells';

/** The table's width from which it shows every column, and from which it shows the main ones. */
export const PLAN_WIDE_PX = 860;
export const PLAN_MIDDLE_PX = 520;
/** A compare adds the Previous columns, so each tier starts wider. */
const COMPARE_WIDE_PX = 1060;
const COMPARE_MIDDLE_PX = 640;

/** The tier of a width; 0 is a box not measured yet (a test's), which draws every column. */
export function planTierOf(width: number, compared = false): PlanTier {
  const wide = compared ? COMPARE_WIDE_PX : PLAN_WIDE_PX;
  const middle = compared ? COMPARE_MIDDLE_PX : PLAN_MIDDLE_PX;
  return width === 0 || width >= wide ? 'wide' : width >= middle ? 'middle' : 'narrow';
}

/** A gone row's click: it selects nothing. */
const NO_SELECT = () => {};

/** A row of the grid: 28px, 12px at the sides, 12px between the columns. */
const ROW = 'grid items-center h-7 px-3 gap-x-3';

/** The header's words of a column, with its tip on hover and focus and no underline. */
function HeaderWords({ label, tip }: { label: string; tip?: string | undefined }) {
  if (!tip) return label;
  return (
    <InfoTip text={tip} underline="none">
      {label}
    </InfoTip>
  );
}

/**
 * The header of the grid: one row of column headings, and with a compare on, a row above it that
 * groups Current and Previous under the metric's name.
 */
function GridHeader({
  shown,
  columns,
  template,
  compared
}: {
  shown: readonly Column[];
  columns: PlanColumns;
  template: string;
  compared: boolean;
}) {
  const align = (column: Column) => (column === 'node' ? '' : 'text-right');
  // The group row only names pairs: with none shown (the narrow tier), it is not drawn.
  const grouped = compared && shown.some((column) => groupOf(column, columns, shown) !== undefined);
  return (
    <div
      className="sticky top-0 z-10 border-b"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      {grouped && (
        // The metric above its two columns. The headings below carry the same words for a screen
        // reader in their names, so this row is hidden from it.
        <div
          aria-hidden
          className="grid items-end h-5 px-3 gap-x-3 text-12"
          style={{ gridTemplateColumns: template, color: 'var(--color-foreground-secondary)' }}
          data-testid="plan-compare-groups"
        >
          {shown.map((column, i) => {
            const group = groupOf(column, columns, shown);
            const next = shown[i + 1];
            const first =
              group !== undefined && next !== undefined && groupOf(next, columns, shown) === group;
            const second =
              i > 0 &&
              group !== undefined &&
              groupOf(shown[i - 1] as Column, columns, shown) === group;
            if (second) return null;
            return (
              <span
                key={column}
                className="min-w-0 truncate text-right"
                style={first ? { gridColumn: 'span 2' } : undefined}
              >
                {first ? group : ''}
              </span>
            );
          })}
        </div>
      )}
      <GridPart
        role="row"
        className={ROW}
        style={{ gridTemplateColumns: template, color: 'var(--color-foreground-secondary)' }}
      >
        {shown.map((column) => {
          const group = compared ? groupOf(column, columns, shown) : undefined;
          const { label, tip } = headerOf(column, columns, group !== undefined);
          return (
            <GridPart
              key={column}
              role="columnheader"
              className={`text-12 font-normal min-w-0 truncate ${align(column)}`}
              {...(group ? { 'aria-label': `${group}, ${label.toLowerCase()}` } : {})}
            >
              <HeaderWords label={label} tip={tip} />
            </GridPart>
          );
        })}
      </GridPart>
    </div>
  );
}

/**
 * The plan as a tree-table: one 28px row per step, `role="treegrid"`. The grid is
 * the one tab stop and owns the keyboard: the arrows move and open, Enter opens the panel, Escape
 * closes it, Home and End, and `/` goes to the filter. The selected row is the active
 * descendant, so rows are never focused themselves.
 */
export const PlanTreeGrid = memo(function PlanTreeGrid({
  plan,
  tier,
  roomy = true,
  tiny = false,
  px = 0,
  onFocusFilter,
  inlinePanel
}: {
  plan: PlanViewController;
  tier: PlanTier;
  /** The table is 900 px or wider: Total shows. */
  roomy?: boolean;
  /** The table's width in px, for the narrow tier's drops; 0 is not measured yet. */
  px?: number;
  /** The table is under `TINY_COMPARE_PX`: a compare keeps its Current measure only. */
  tiny?: boolean;
  onFocusFilter: () => void;
  /** The panel under the selected row, in the middle tier. */
  inlinePanel?: React.ReactNode;
}) {
  const prefix = useId();
  const gridRef = useRef<HTMLDivElement>(null);
  const { rows, columns, findings, selectedId, compare } = plan;
  // A filter is on when it dims a row or matches one.
  const filtered = rows.some((row) => row.match || row.dimmed);
  const compared = compare !== null;
  const shown = gridColumnsOf(columns, tier, compared, roomy, tiny, px);
  // The key detail drops with the share bar, in the narrow tier.
  const engine = plan.summary.engine;
  // Under `PLAN_SMALL_PX` the row is the step and its measure: the step cell is the table less the
  // measure's 5.5rem, the grid's two 12 px gaps and the row's padding.
  const partsPx = tier === 'narrow' && px > 0 && px < PLAN_SMALL_PX ? px - 136 : undefined;
  const detailOf = (node: PlanNode) =>
    tier === 'narrow' || node.kind === MORE_STEPS ? undefined : planDetailOf(node, engine);
  const template = templateOf(shown, compared && tier === 'narrow' && !tiny);
  const rowDomId = (id: string) => `${prefix}-row-${id}`;
  const selectedShown = rows.some((row) => !row.gone && row.node.id === selectedId);

  /** Bring the selected row into view after the next paint, when it exists. */
  const reveal = () =>
    requestAnimationFrame(() =>
      gridRef.current
        ?.querySelector('[role="row"][aria-selected="true"]')
        ?.scrollIntoView?.({ block: 'nearest' })
    );

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    // The grid's keys act only while the grid holds the focus: a key on a button of the step panel
    // under a row (the middle tier) stays the button's.
    if (event.target !== event.currentTarget) return;
    switch (event.key) {
      case 'ArrowDown':
        plan.move(1);
        break;
      case 'ArrowUp':
        plan.move(-1);
        break;
      case 'ArrowRight':
        plan.right();
        break;
      case 'ArrowLeft':
        plan.left();
        break;
      case 'Home':
        plan.first();
        break;
      case 'End':
        plan.last();
        break;
      case 'Enter':
        plan.openPanel();
        break;
      // Escape is the plan section's: zoom, then the panel, then the filter.
      case '/':
        onFocusFilter();
        break;
      default:
        return;
    }
    event.preventDefault();
    event.stopPropagation();
    reveal();
  };

  const findingsOf = (id: string) => findings.filter((f) => f.nodeId === id);
  /** A press on a row keeps the focus on the grid, the one tab stop, and not on a cell. */
  const keepFocus = (event: React.MouseEvent) => {
    event.preventDefault();
    gridRef.current?.focus();
  };

  return (
    <div
      ref={gridRef}
      role="treegrid"
      aria-label="Plan"
      aria-activedescendant={
        selectedShown && selectedId !== null ? rowDomId(selectedId) : undefined
      }
      tabIndex={0}
      onKeyDown={onKeyDown}
      className="outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-border-focus min-w-0"
      data-testid="plan-tree"
      data-tier={tier}
    >
      <GridHeader shown={shown} columns={columns} template={template} compared={compared} />
      {rows.map((row) => {
        const { node } = row;
        const path = filtered && !row.match && !row.dimmed;
        // A gone step keeps the older plan's id, which a shown step can have too: it takes no
        // selection, no click and no panel.
        const selected = !row.gone && node.id === selectedId;
        // A compare's row that did not change, or a gone step, is quieter.
        const quiet =
          compare !== null &&
          (row.gone === true ||
            (!compare.added.has(node.id) && plan.colors.get(node.id)?.change === undefined));
        const rowFindings = findingsOf(node.id);
        return (
          <PlanGridRow
            // A gone step keeps its older plan's id, which a shown step can have too.
            key={row.gone ? `gone-${node.id}` : node.id}
            domId={rowDomId(row.gone ? `gone-${node.id}` : node.id)}
            row={row}
            path={path}
            quiet={quiet}
            selected={selected}
            template={template}
            onSelect={row.gone ? NO_SELECT : () => plan.select(node.id, true)}
            onMouseDown={keepFocus}
            after={selected && inlinePanel ? inlinePanel : null}
          >
            {shown.map((column) => (
              <GridPart key={column} role="gridcell" className="min-w-0 h-full flex items-center">
                {/* The step cell takes the row's height, for its tree guides. */}
                <div className={column === 'node' ? 'min-w-0 w-full h-full' : 'min-w-0 w-full'}>
                  <Cell
                    column={column}
                    row={row}
                    columns={columns}
                    findings={rowFindings}
                    onToggle={() => plan.toggle(node.id)}
                    // The phrase has its own column; "N more steps" says it here.
                    describe={node.kind === MORE_STEPS}
                    detail={detailOf(node)}
                    partsPx={partsPx}
                    compare={compare}
                    colors={plan.colors.get(node.id)}
                    stopped={plan.stoppedEarly.has(node.id)}
                  />
                </div>
              </GridPart>
            ))}
          </PlanGridRow>
        );
      })}
    </div>
  );
});

/**
 * A part of the grid: a row, a cell or a column header. They are div elements with grid roles, as
 * the tree view's treegrid has: a CSS grid row places its cells by the one column template, and a
 * table row cannot take that template. Each part has `tabIndex={-1}`, because the grid is the one
 * tab stop and points at the selected row with `aria-activedescendant`.
 */
function GridPart({
  role,
  ...props
}: { role: 'row' | 'gridcell' | 'columnheader' } & React.HTMLAttributes<HTMLDivElement> & {
    'data-plan-node'?: string;
  }) {
  return <div role={role} tabIndex={-1} {...props} />;
}

/** One row: a click selects the step and opens its panel. */
function PlanGridRow({
  domId,
  row,
  path,
  quiet,
  selected,
  template,
  onSelect,
  onMouseDown,
  after,
  children
}: {
  domId: string;
  row: PlanRow;
  /** A filter is on, and the row is on the path to a match. */
  path: boolean;
  /** A compare's row whose numbers did not change, or a gone step. */
  quiet: boolean;
  selected: boolean;
  template: string;
  onSelect: () => void;
  onMouseDown: (event: React.MouseEvent) => void;
  after: React.ReactNode;
  children: React.ReactNode;
}) {
  const { node } = row;
  return (
    <>
      <GridPart
        role="row"
        id={domId}
        aria-level={row.depth + 1}
        aria-expanded={row.expandable ? row.expanded : undefined}
        aria-selected={selected}
        data-plan-node={row.gone ? `gone-${node.id}` : node.id}
        data-gone={row.gone ? 'true' : undefined}
        data-dimmed={row.dimmed ? 'true' : undefined}
        data-match={row.match ? 'true' : undefined}
        className={`${ROW} cursor-pointer select-none transition-colors ${
          selected ? '' : 'hover:bg-hover'
        }`}
        style={{
          gridTemplateColumns: template,
          // A filter draws the match at full contrast with a mark, the rows on its path in the
          // secondary text and the other rows in the muted text, each at 4.5:1 or more. Half
          // opacity would give 2.8:1 to 3.1:1 on a light ground.
          // The selection ground is lighter than the plain one in the dark theme: the secondary
          // text (the identifiers, the step's phrase) moves toward the text colour to keep 4.5:1
          // there. The selection replaces the path.
          ...rowStyleOf({ dimmed: row.dimmed, path, match: row.match, selected, quiet }),
          color: 'var(--color-foreground)'
        }}
        onClick={onSelect}
        onMouseDown={onMouseDown}
      >
        {children}
      </GridPart>
      {after && (
        <GridPart
          role="row"
          aria-label={`Details of ${node.kind}`}
          className="border-y"
          style={{ borderColor: 'var(--color-border)' }}
        >
          <GridPart role="gridcell">{after}</GridPart>
        </GridPart>
      )}
    </>
  );
}
