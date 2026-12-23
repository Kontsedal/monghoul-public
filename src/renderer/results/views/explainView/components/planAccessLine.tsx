import { Button } from '@renderer/primitives/form/button';
import {
  accessShown,
  type PlanAccess
} from '@renderer/results/views/explainView/planModel/planAccess';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdCheck, MdInfoOutline, MdWarningAmber } from 'react-icons/md';

/**
 * The words a screen reader says for a read, and the chip's tooltip. The engine's word is here
 * only: in the chip, "Index scan IXSCAN" would read as a stutter. The table keeps
 * IXSCAN and COLLSCAN for a reader who searches for them.
 */
const accessWords = (a: PlanAccess) =>
  `${a.plain} (${a.word})${a.relation ? ` of ${a.relation}` : ''}${
    a.partitions ? `, ${a.partitions} partitions` : ''
  }${a.granules ? `, ${a.granules}` : ''}${a.index ? ` through ${a.index}` : ''}`;

/**
 * One read: the app's own small control, as Show step and Copy index statement are, not a tinted
 * pill. The text is in the text colour, the table and the index in the table's identifier style,
 * and only the mark carries the tone: a plain check in the success colour for an index read, the
 * warning triangle in amber for a warning, the note's mark for a read a rule noted, no mark for a
 * plain full scan. A click selects the read's step, as the most-time name does.
 */
function AccessChip({ access, onSelect }: { access: PlanAccess; onSelect: (id: string) => void }) {
  // Only the mark carries the tone; a full scan a rule noted keeps the note's mark.
  const Mark =
    access.tone === 'bad'
      ? MdWarningAmber
      : access.tone === 'good'
        ? MdCheck
        : access.tone === 'note'
          ? MdInfoOutline
          : undefined;
  const markColor =
    access.tone === 'bad'
      ? 'var(--plan-bad)'
      : access.tone === 'good'
        ? 'var(--plan-good)'
        : 'var(--color-foreground-tertiary)';
  // The tip opens on hover and on keyboard focus, as the readout's do; a native title opens on
  // hover only.
  const [rect, setRect] = useState<DOMRect | null>(null);
  const tipId = `plan-access-tip${useId()}`;
  const tip = `${accessWords(access)}.${access.finding ? ` ${access.finding}.` : ''} Show the step.`;
  const open = (event: React.SyntheticEvent<HTMLButtonElement>) =>
    setRect(event.currentTarget.getBoundingClientRect());
  return (
    <Button
      variant="secondary"
      size="xs"
      className="h-auto min-h-6 max-w-full min-w-0 py-0.5 gap-1.5 text-12 font-normal text-left whitespace-normal break-words"
      onClick={() => onSelect(access.id)}
      onMouseEnter={open}
      onMouseLeave={() => setRect(null)}
      onFocus={open}
      onBlur={() => setRect(null)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && rect) {
          event.stopPropagation();
          setRect(null);
        }
      }}
      aria-label={`${accessWords(access)}. Show the step.`}
      aria-describedby={rect && access.finding ? tipId : undefined}
      data-testid="plan-access-chip"
      data-tip={tip}
      data-tone={access.tone}
      data-method={access.method}
    >
      {Mark && <Mark size={14} aria-hidden className="shrink-0" style={{ color: markColor }} />}
      <span className="min-w-0">
        {access.plain}
        {access.relation && (
          <>
            {' · '}
            <span
              className="font-mono text-11"
              style={{ color: 'var(--color-foreground-secondary)' }}
            >
              {access.relation}
            </span>
          </>
        )}
        {access.partitions && <> · {access.partitions} partitions</>}
        {/* One form for every engine, method · table · index; a ClickHouse
            pruned read says its granules in the index's place, and names its indexes in the tip. */}
        {access.granules ? (
          <> · {access.granules}</>
        ) : (
          access.index && (
            <>
              {' · '}
              <span
                className="font-mono text-11"
                style={{ color: 'var(--color-foreground-secondary)' }}
              >
                {access.index}
              </span>
            </>
          )
        )}
      </span>
      {rect && <AccessTip id={tipId} rect={rect} text={tip} />}
    </Button>
  );
}

/** A chip's tip, in the app's tooltip look (`InfoTip`): under the chip, or over it at the foot. */
function AccessTip({ id, rect, text }: { id: string; rect: DOMRect; text: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - box.width - 8));
    const below = rect.bottom + 6;
    const top =
      below + box.height + 8 <= window.innerHeight ? below : Math.max(8, rect.top - 6 - box.height);
    setPos({ top, left });
  }, [rect]);
  return createPortal(
    <div
      ref={ref}
      id={id}
      role="tooltip"
      className="fixed pointer-events-none z-tooltip px-3 py-2 text-11 leading-relaxed rounded w-[280px] bg-background-tertiary border border-border text-foreground-secondary"
      style={{ top: pos?.top ?? -9999, left: pos?.left ?? -9999, opacity: pos ? 1 : 0 }}
      data-testid="plan-access-tip"
    >
      {text}
    </div>,
    document.body
  );
}

/**
 * The access line: how the plan reads each relation, the first thing a
 * reader looks for. One chip for each read in plan order, the reads of three tables, then "+N
 * more", which shows the rest. Under 480 px of the plan the chips stand one under the other.
 */
export function PlanAccessLine({
  access,
  onSelect
}: {
  access: readonly PlanAccess[];
  onSelect: (id: string) => void;
}) {
  const [all, setAll] = useState(false);
  if (access.length === 0) return null;
  const first = accessShown(access);
  const shown = all ? access : first;
  const more = access.length - first.length;
  return (
    <div
      className="flex flex-col items-start gap-1 @[480px]:flex-row @[480px]:flex-wrap @[480px]:items-center @[480px]:gap-x-1.5 min-w-0"
      data-testid="plan-access"
    >
      {shown.map((a) => (
        <AccessChip key={a.id} access={a} onSelect={onSelect} />
      ))}
      {more > 0 && (
        <Button
          variant="ghost"
          size="xs"
          className="font-normal"
          onClick={() => setAll(!all)}
          aria-expanded={all}
          data-testid="plan-access-more"
        >
          {all ? 'Fewer' : `+${more} more`}
        </Button>
      )}
    </div>
  );
}
