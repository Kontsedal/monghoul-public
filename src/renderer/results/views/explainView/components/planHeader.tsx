import { InfoTip } from '@renderer/components/infoTip';
import { Menu, type MenuItem } from '@renderer/components/menu';
import { Button } from '@renderer/primitives/form/button';
import { SegmentedGroup, type SegmentedOption } from '@renderer/primitives/form/segmentedGroup';
import type {
  PlanShape,
  PlanViewController
} from '@renderer/results/views/explainView/explainView.types';
import { readoutToneOf, type Tone } from '@renderer/results/views/explainView/planModel/planColor';
import {
  modeSentence,
  modeShort,
  type PlanReadoutItem
} from '@renderer/results/views/explainView/planModel/planFormat';
import type React from 'react';
import { memo, useState } from 'react';
import { MdContentCopy, MdExpandMore, MdSearch } from 'react-icons/md';
import { PlanHistoryMenu } from './planHistoryMenu';
import { PlanLegendButton } from './planLegendButton';
import { TONE_TEXT } from './planTones';

/**
 * The Copy menu of the plan's header. A menu trigger with its own open state, which is
 * UI-local, as the client guide allows for a dropdown. The copies are the controller's.
 */
const PlanCopyMenu = memo(function PlanCopyMenu({
  copy,
  hasRaw
}: {
  copy: PlanViewController['copy'];
  hasRaw: boolean;
}) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const items: MenuItem[] = [
    { id: 'text', label: 'Copy plan as text', onClick: () => copy('text') },
    { id: 'markdown', label: 'Copy as Markdown', onClick: () => copy('markdown') },
    {
      id: 'raw',
      label: 'Copy raw',
      onClick: () => copy('raw'),
      disabled: !hasRaw,
      ...(hasRaw ? {} : { disabledReason: "This view has no copy of the server's answer." })
    }
  ];
  return (
    <>
      <Button
        variant="ghost"
        size="xs"
        onClick={(event) => setAnchor(anchor ? null : event.currentTarget)}
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        aria-label="Copy"
        data-testid="plan-copy-menu"
      >
        <MdContentCopy size={12} aria-hidden />
        {/* An icon in a narrow plan; the button keeps its name. */}
        <span className="hidden @[480px]:inline">Copy</span>
        <MdExpandMore size={12} aria-hidden />
      </Button>
      <Menu
        items={items}
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
      />
    </>
  );
});

/**
 * Table or Time: the plan's two drawings, as the shared segmented group at its smallest
 * size. Drawn only where the plan has a Time view.
 */
function ShapeSwitch({ plan }: { plan: PlanViewController }) {
  return (
    <SegmentedGroup
      ariaLabel="Plan drawing"
      size="xs"
      options={SHAPES}
      value={plan.shape}
      onChange={plan.setShape}
    />
  );
}

/** The plan's two drawings, as the switch names them. */
const SHAPES: readonly SegmentedOption<PlanShape>[] = [
  // "Steps", not "Table": a SQL tab names its result view Table 30 px away.
  { key: 'table', label: 'Steps' },
  { key: 'time', label: 'Time' }
];

/** A quiet line of the header: a sentence, and the button that acts on it. */
function HeaderLine({
  testId,
  children,
  action
}: {
  testId: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 min-w-0" data-testid={testId}>
      <span className="text-12 min-w-0" style={{ color: 'var(--color-foreground-secondary)' }}>
        {children}
      </span>
      {action}
    </div>
  );
}

/**
 * The lines a history adds to the header: that the shown plan is an older one, with the
 * way back to the latest, and the compare with its baseline and its notes.
 */
function HistoryLines({ plan }: { plan: PlanViewController }) {
  const { history, compare } = plan;
  if (!history) return null;
  const shown = history.items.find((item) => item.id === history.shownId);
  const latest = history.items.find((item) => item.id === history.latestId);
  const older = shown !== undefined && history.shownId !== history.latestId;
  return (
    <>
      {older && latest && (
        <HeaderLine
          testId="plan-older"
          action={
            <Button variant="secondary" size="xs" onClick={() => history.show(latest.id)}>
              Show the latest
            </Button>
          }
        >
          An older plan of this tab, from {shown.time}. The latest is plan {latest.position} of{' '}
          {history.items.length}.
        </HeaderLine>
      )}
      {compare && history.baseline && (
        <HeaderLine
          testId="plan-compare"
          action={
            <Button variant="ghost" size="xs" onClick={() => history.compareWith(null)}>
              Stop comparing
            </Button>
          }
        >
          Compared with {history.baseline.words}.
        </HeaderLine>
      )}
      {compare?.notes.map((note) => (
        <HeaderLine key={note} testId="plan-compare-note">
          {note}
        </HeaderLine>
      ))}
    </>
  );
}

/**
 * A readout value: neutral, unless a rule's warning is about it or a compare moved it
 * past its threshold. In a compare the older value stays neutral and the shown one takes the tone.
 */
function ReadoutValue({ item, tone }: { item: PlanReadoutItem; tone: Tone | undefined }) {
  const color = tone ? TONE_TEXT[tone] : 'var(--color-foreground)';
  return (
    <dd
      className="min-w-0 text-12 leading-5 @[480px]:text-lg @[480px]:leading-6 font-mono font-medium tabular-nums"
      style={{ color: 'var(--color-foreground)' }}
      data-tone={tone}
    >
      {/* The verdict says "4.5× faster" one time; the readout shows the two values and the
          arrow, and a value that did not change shows one value. */}
      {item.previous !== undefined &&
      item.current !== undefined &&
      item.previous !== item.current ? (
        <>
          {item.previous} → <span style={{ color }}>{item.current}</span>
        </>
      ) : (
        <span style={{ color }}>{item.current ?? item.value}</span>
      )}
    </dd>
  );
}

/**
 * The plan's header: "Plan" and the mode in a few quiet words, the
 * history, How to read this plan and Copy at the right, the history's lines, then the
 * readout, which leads: large values with small labels. A sharded aggregate's merge note follows
 * it in the secondary colour. With a compare on, each number shows the older plan's before it.
 */
export const PlanHeader = memo(function PlanHeader({
  plan,
  filter
}: {
  plan: PlanViewController;
  /** Filter steps, for a plan of `FILTER_MIN_STEPS` or more: on while a filter is set. */
  filter?: { on: boolean; onOpen: () => void } | undefined;
}) {
  const { summary, readout, readoutNote } = plan;
  return (
    // A container: under 480 px of the plan's own width the readout is a compact grid and Copy an
    // icon, so a plan in a narrow split keeps its height for the steps.
    <div className="@container flex flex-col gap-3 px-3 pt-3 pb-4" data-testid="plan-header">
      {/* The menus go under the words when the box is too narrow for both. */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 min-w-0 flex-1 basis-48">
          <h3 className="text-13 font-semibold" style={{ color: 'var(--color-foreground)' }}>
            Plan
          </h3>
          <p
            className="text-12 min-w-0"
            style={{ color: 'var(--color-foreground-secondary)' }}
            title={modeSentence(summary)}
            data-testid="plan-mode"
          >
            {modeShort(summary)}
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-1 min-w-0 max-w-full ml-auto">
          {plan.history && <PlanHistoryMenu history={plan.history} />}
          {plan.timeAvailable && <ShapeSwitch plan={plan} />}
          {filter && (
            <Button
              variant="ghost"
              size="xs"
              aria-label="Filter steps"
              title="Filter steps (/)"
              aria-pressed={filter.on}
              onClick={filter.onOpen}
              className={filter.on ? 'bg-active text-foreground' : ''}
              data-testid="plan-filter-button"
            >
              <MdSearch size={14} aria-hidden />
            </Button>
          )}
          <PlanLegendButton plan={plan} />
          <div className="shrink-0">
            <PlanCopyMenu copy={plan.copy} hasRaw={plan.hasRaw} />
          </div>
        </div>
      </div>
      <HistoryLines plan={plan} />
      {readout.length > 0 && (
        <dl
          className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1 @[480px]:flex @[480px]:flex-wrap @[480px]:gap-x-6 @[480px]:gap-y-2"
          aria-label="Plan readout"
          data-testid="plan-readout"
        >
          {readout.map((item) => (
            <div
              key={item.label}
              className="contents @[480px]:flex @[480px]:items-baseline @[480px]:gap-2 @[480px]:min-w-0"
            >
              <dt className="text-12" style={{ color: 'var(--color-foreground-secondary)' }}>
                <InfoTip text={item.tooltip} underline="none">
                  {item.label}
                </InfoTip>
              </dt>
              <ReadoutValue item={item} tone={readoutToneOf(item, plan.findings)} />
            </div>
          ))}
        </dl>
      )}
      {readoutNote && (
        <p
          className="text-12 -mt-1"
          style={{ color: 'var(--color-foreground-secondary)' }}
          data-testid="plan-readout-note"
        >
          {readoutNote}
        </p>
      )}
    </div>
  );
});
