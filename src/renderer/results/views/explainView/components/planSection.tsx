import { useContainerWidth } from '@renderer/hooks/useContainerWidth';
import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Button } from '@renderer/primitives/form/button';
import { SearchInput } from '@renderer/primitives/form/searchInput';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import { countText } from '@renderer/results/views/explainView/planModel/planFormat';
import {
  FILTER_MIN_STEPS,
  stepCountOf
} from '@renderer/results/views/explainView/planModel/planTable';
import { useThemeIfAny } from '@renderer/theme/context';
import type { PlanFinding } from '@shared/providers/plan/planFindings';
import type { PlanExtra } from '@shared/providers/plan/planModel';
import type React from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { MdChevronLeft } from 'react-icons/md';
import { MetricRow } from './metricRow';
import { PlanCandidates } from './planCandidates';
import { PlanFindingsStrip } from './planFindingsStrip';
import { PLAN_GROUND } from './planGridCells';
import { PlanHeader } from './planHeader';
import { PlanNodePanel } from './planNodePanel';
import { PlanTimeView } from './planTimeView';
import { heatMixOf, PLAN_ROLE_VARS } from './planTones';
import { PLAN_MIDDLE_PX, PLAN_WIDE_PX, PlanTreeGrid, planTierOf } from './planTreeGrid';

/** The step panel's width beside the table (320 to 360px). */
const PANEL_PX = 340;
/**
 * The plan box's width from which the step panel goes beside the table: the panel and a table in
 * its middle tier. Under it the panel opens under the selected row, and under
 * `PLAN_MIDDLE_PX` it takes the table's place.
 */
const SIDE_PX = PANEL_PX + 760;

/** The table's width from which Total, ms shows after the self time. */
const ROOMY_PX = 900;
/** Under this table width a compare keeps the Current measure only. */
const TINY_COMPARE_PX = 300;

/** The drawing that holds the plan's one tab stop: the table's grid or the Time view's tree. */
const DRAWING = '[data-testid="plan-tree"], [data-testid="plan-time-tree"]';

/**
 * The focus target of the drawing that shows, and its selected step: one helper
 * for the Table and the Time view, so a closed filter, Back to plan and a closed panel give the
 * focus back to the drawing the user was in.
 */
function drawingOf(section: HTMLElement | null): {
  focus: () => void;
  reveal: () => void;
} {
  const drawing = section?.querySelector<HTMLElement>(DRAWING) ?? null;
  return {
    focus: () => drawing?.focus(),
    reveal: () =>
      drawing
        ?.querySelector(
          '[role="row"][aria-selected="true"], [role="treeitem"][aria-selected="true"]'
        )
        ?.scrollIntoView?.({ block: 'nearest' })
  };
}

/** The plan's own facts (planning buffers, JIT, triggers, settings), closed under the table. */
function PlanExtras({ extras }: { extras: readonly PlanExtra[] }) {
  if (extras.length === 0) return null;
  return (
    <Disclosure variant="inline" summary="Plan details" className="@container px-3 py-2">
      <div className="max-w-xl">
        {extras.map((extra, i) => (
          <MetricRow
            key={`${extra.group}-${extra.label}-${i}`}
            label={`${extra.group}: ${extra.label}`}
            value={`${typeof extra.value === 'number' ? countText(extra.value) : extra.value}${
              extra.unit ? ` ${extra.unit}` : ''
            }`}
          />
        ))}
      </div>
    </Disclosure>
  );
}

/**
 * A plan of any engine: the header, the findings, the filter, and the
 * tree-table with its step panel. Under the table: the plan's own facts and MongoDB's rejected
 * plans. The panel's place follows the plan box's own width: beside the table from `SIDE_PX`,
 * under the selected row from `PLAN_MIDDLE_PX`, and in the table's place below that, with Back to
 * plan, which gives back the selection, the scroll and the focus. The measuring ref sits on the
 * box every branch draws.
 */
export const PlanSection = memo(function PlanSection({ plan }: { plan: PlanViewController }) {
  const { width, containerRef } = useContainerWidth(PLAN_WIDE_PX);
  const filterRef = useRef<HTMLInputElement>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const compared = plan.compare !== null;
  const tier = planTierOf(width, compared);
  // The heat levels tuned to the theme on screen: neutral
  // shares that hold their steps and the labels on them.
  const theme = useThemeIfAny()?.currentTheme;
  const heatVars = useMemo(() => {
    const c = theme?.colors as unknown as Record<string, string> | undefined;
    if (!c?.['foreground'] || !c['background']) return {};
    const mix = heatMixOf({
      foreground: c['foreground'],
      background: c['background'],
      ...(c['backgroundSecondary'] ? { backgroundSecondary: c['backgroundSecondary'] } : {})
    });
    return {
      '--plan-quiet-share': `${mix.quietText}%`,
      '--plan-quiet2-share': `${mix.quiet2Text}%`,
      '--plan-warm-share': `${mix.warmText}%`,
      '--plan-hot-share': `${mix.hotText}%`
    } as React.CSSProperties;
  }, [theme]);
  const node = plan.panelOpen ? plan.selectedNode : undefined;
  const side = node !== undefined && (width === 0 || width >= SIDE_PX);
  const tableWidth = side && width > 0 ? Math.max(1, width - PANEL_PX) : width;
  // The columns follow the width the table keeps with the panel beside it, open or not, so the
  // column set does not change when the panel opens.
  const columnsWidth = width >= SIDE_PX ? width - PANEL_PX : width;
  const tableTier = width > 0 ? planTierOf(columnsWidth, compared) : tier;
  // A narrow box puts the panel in the table's place: the focus goes into the panel when it
  // opens, and back to the grid, which points at the row it scrolls into view, when Back to plan
  // closes it.
  const narrowPanel = width > 0 && width < PLAN_MIDDLE_PX && node !== undefined;
  const wasNarrowPanel = useRef(false);
  useEffect(() => {
    const section = sectionRef.current;
    if (narrowPanel) section?.querySelector<HTMLElement>('[data-testid="plan-back"]')?.focus();
    else if (wasNarrowPanel.current) {
      const drawing = drawingOf(section);
      drawing.focus();
      drawing.reveal();
    }
    wasNarrowPanel.current = narrowPanel;
  }, [narrowPanel]);

  /** Bring the selected step into view after the next paint, in the drawing that shows. */
  const reveal = () => requestAnimationFrame(() => drawingOf(sectionRef.current).reveal());
  const showFinding = (finding: PlanFinding) => {
    plan.showFinding(finding);
    reveal();
  };
  /** The verdict's most-time step: select it and open its panel. */
  const showStep = (id: string) => {
    plan.select(id, true);
    reveal();
  };

  // Beside the table and under the row the panel's header holds Close; in the table's place, Back
  // to plan above it takes the panel away.
  const panelOf = (heading: React.ReactNode | null) =>
    node ? (
      <PlanNodePanel
        node={node}
        findings={plan.findings}
        compare={plan.compare}
        onCopySql={plan.copySql}
        onCreateIndex={plan.createIndex}
        engine={plan.summary.engine}
        colors={plan.colors.get(node.id)}
        members={plan.groups.get(node.id)?.members}
        stopped={plan.stoppedEarly.has(node.id)}
        onSelectMember={showStep}
        {...(heading ? { heading } : { onClose: plan.closePanel })}
      />
    ) : null;

  // A filter that matches no step says so, with the way to clear it.
  const noMatch = plan.filter.trim() !== '' && !plan.rows.some((row) => row.match);

  /*
   * Filter steps: no row at rest. The header's button (a plan of
   * `FILTER_MIN_STEPS` or more) or `/` on the grid opens it with the focus in it; Escape clears it,
   * closes it and gives the focus back to where it came from; an empty field closes on blur, and a
   * set filter keeps it open. A new plan closes it, as it clears the filter.
   */
  const [filterOpen, setFilterOpen] = useState(false);
  const openedFrom = useRef<'button' | 'grid' | null>(null);
  const filterShown = filterOpen || plan.filter !== '';
  const offerFilter = stepCountOf(plan.roots) >= FILTER_MIN_STEPS;
  const openFilter = (from: 'button' | 'grid') => {
    openedFrom.current = from;
    setFilterOpen(true);
  };
  useEffect(() => {
    if (filterShown && openedFrom.current !== null) filterRef.current?.focus();
  }, [filterShown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `plan.summary` is the trigger: a new plan (a new summary object) closes the filter, and the body never reads it. Not `plan.roots`, which a group change also renews.
  useEffect(() => {
    setFilterOpen(false);
    openedFrom.current = null;
  }, [plan.summary]);
  const closeFilter = () => {
    plan.setFilter('');
    setFilterOpen(false);
    const back =
      openedFrom.current === 'button'
        ? sectionRef.current?.querySelector<HTMLElement>('[data-testid="plan-filter-button"]')
        : null;
    if (back) back.focus();
    else drawingOf(sectionRef.current).focus();
    openedFrom.current = null;
  };

  const onFilterKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      drawingOf(sectionRef.current).focus();
    }
  };

  /**
   * Escape in the plan, one place for every drawing and the panel, in this order:
   * zoom out, close the step panel, close the filter. It is consumed when it did one of them, so a
   * window fullscreen does not also end on the same key press. True when it did one.
   */
  const dismiss = (): boolean => {
    if (plan.zoomId !== null) {
      plan.zoomTo(null);
      return true;
    }
    if (plan.panelOpen) {
      // The focus may be on a button of the panel, which goes: it comes back to the drawing.
      const inPanel = sectionRef.current
        ?.querySelector('[data-testid="plan-node-panel"]')
        ?.contains(document.activeElement);
      plan.closePanel();
      if (inPanel) requestAnimationFrame(() => drawingOf(sectionRef.current).focus());
      return true;
    }
    if (filterShown) {
      closeFilter();
      return true;
    }
    return false;
  };
  // The app's dispatcher offers Escape to its claims in the capture phase, before any handler
  // here: the plan claims it while it has something to dismiss and the key is pressed in it.
  useEscapeClaim(plan.zoomId !== null || plan.panelOpen || filterShown, (event) =>
    event.target instanceof Node && sectionRef.current?.contains(event.target) ? dismiss() : false
  );
  /** The same, for a view drawn with no keybinding dispatcher, as in a component test. */
  const onSectionKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    if (dismiss()) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <div ref={containerRef} className="h-full min-w-0">
      {/* biome-ignore lint/a11y/noNoninteractiveElementInteractions: the section owns the plan's Escape for the grid, the tree, the panel's buttons and the filter, which bubble it here; it adds no action of its own. */}
      <section
        ref={sectionRef}
        aria-label="Query execution plan"
        className="h-full flex flex-col min-w-0"
        onKeyDown={onSectionKeyDown}
        // The colour roles' tokens, one place for the whole plan.
        style={{ ...PLAN_ROLE_VARS, ...heatVars, backgroundColor: PLAN_GROUND }}
        data-testid="explain-view"
        data-plan-tier={tier}
      >
        <div className="shrink-0">
          <PlanHeader
            plan={plan}
            filter={
              offerFilter ? { on: filterShown, onOpen: () => openFilter('button') } : undefined
            }
          />
          <PlanFindingsStrip
            plan={plan}
            roots={plan.roots}
            onShow={showFinding}
            onShowStep={showStep}
          />
        </div>
        {narrowPanel ? (
          <div
            className="flex-1 min-h-0 overflow-auto border-t"
            style={{ borderColor: 'var(--color-border)' }}
          >
            {panelOf(
              <Button
                variant="ghost"
                size="xs"
                // One focus ring: the ring with its offset read as two when the focus moves here
                // as the panel opens.
                className="self-start -ml-1.5 focus:ring-0 focus:ring-offset-0"
                onClick={plan.closePanel}
                data-testid="plan-back"
              >
                <MdChevronLeft size={14} aria-hidden />
                Back to plan
              </Button>
            )}
          </div>
        ) : (
          <>
            {filterShown && (
              <div
                className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 border-t"
                style={{ borderColor: 'var(--color-border)' }}
                data-testid="plan-filter-row"
              >
                <SearchInput
                  ref={filterRef}
                  searchSize="xs"
                  variant="quiet"
                  wrapperClassName="w-64 max-w-full"
                  aria-label="Filter the plan"
                  placeholder="Filter steps"
                  value={plan.filter}
                  onChange={(event) => plan.setFilter(event.target.value)}
                  onClear={() => plan.setFilter('')}
                  onKeyDown={onFilterKeyDown}
                  onBlur={() => {
                    if (plan.filter === '') setFilterOpen(false);
                  }}
                />
                {noMatch && (
                  <>
                    <span
                      className="text-12"
                      role="status"
                      style={{ color: 'var(--color-foreground-secondary)' }}
                      data-testid="plan-no-match"
                    >
                      No steps match
                    </span>
                    <Button variant="ghost" size="xs" onClick={() => plan.setFilter('')}>
                      Clear filter
                    </Button>
                  </>
                )}
              </div>
            )}
            <div
              className="flex-1 min-h-0 flex border-t"
              style={{ borderColor: 'var(--color-border)' }}
            >
              <div className="flex-1 min-w-0 overflow-auto">
                {plan.shape === 'time' ? (
                  <PlanTimeView
                    plan={plan}
                    onFocusFilter={() => {
                      if (filterShown) filterRef.current?.focus();
                      else openFilter('grid');
                    }}
                    {...(!side && !narrowPanel && node ? { after: panelOf(null) } : {})}
                  />
                ) : (
                  <PlanTreeGrid
                    plan={plan}
                    tier={tableTier}
                    roomy={columnsWidth === 0 || columnsWidth >= ROOMY_PX}
                    tiny={tableWidth > 0 && tableWidth < TINY_COMPARE_PX}
                    px={columnsWidth}
                    onFocusFilter={() => {
                      if (filterShown) filterRef.current?.focus();
                      else openFilter('grid');
                    }}
                    {...(!side && !narrowPanel && node ? { inlinePanel: panelOf(null) } : {})}
                  />
                )}
                <PlanExtras extras={plan.extras} />
                <PlanCandidates plan={plan} />
              </div>
              {side && (
                <aside
                  className="shrink-0 overflow-auto border-l"
                  style={{ width: PANEL_PX, borderColor: 'var(--color-border)' }}
                  aria-label="Step details"
                >
                  {panelOf(null)}
                </aside>
              )}
            </div>
          </>
        )}
      </section>
    </div>
  );
});
