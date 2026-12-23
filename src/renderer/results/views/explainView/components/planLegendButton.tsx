import { useEscapeClaim } from '@renderer/keybindings/useEscapeClaim';
import { Button } from '@renderer/primitives/form/button';
import type { PlanViewController } from '@renderer/results/views/explainView/explainView.types';
import { memo, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { MdHelpOutline } from 'react-icons/md';
import { FindingMark } from './planFindingsStrip';
import { ROLE_TOKENS } from './planTones';

/** The colour of a legend term by its role. */
const ROLE_COLOR = {
  heat: ROLE_TOKENS.hotText,
  bad: ROLE_TOKENS.bad,
  name: ROLE_TOKENS.relation
} as const;

/** The heat's three fills, cool to hot, as a small swatch beside its term: the bars' corner. */
const HeatSwatch = () => (
  <span aria-hidden className="inline-flex items-center gap-0.5 mr-1.5 align-middle">
    {[ROLE_TOKENS.cool, ROLE_TOKENS.warm, ROLE_TOKENS.hot].map((fill) => (
      <span
        key={fill}
        className="inline-block w-2.5 h-1.5 rounded-sm"
        style={{ backgroundColor: fill }}
      />
    ))}
  </span>
);

import { legendRows } from './planLegend';

/** The legend's width, and its margin to the window's edge. */
const WIDTH = 360;
const MARGIN = 8;

/**
 * "How to read this plan": a small `?` button beside Copy that opens the legend as rows,
 * a term then its meaning. A press or Enter opens and closes it; Escape and a press outside close
 * it, and the focus stays on the button.
 */
export const PlanLegendButton = memo(function PlanLegendButton({
  plan
}: {
  plan: PlanViewController;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  // The shared Button takes no ref, so the box around it finds the button.
  const wrapRef = useRef<HTMLSpanElement>(null);
  const buttonOf = () => wrapRef.current?.querySelector('button') ?? null;
  const boxRef = useRef<HTMLDivElement>(null);
  const id = useId();

  useEscapeClaim(open, () => {
    setOpen(false);
    buttonOf()?.focus();
    return true;
  });

  // Under the button, its right edge at the button's, inside the window; above when it fits
  // better there.
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const button = wrapRef.current?.querySelector('button')?.getBoundingClientRect();
    const height = boxRef.current?.getBoundingClientRect().height ?? 0;
    if (!button) return;
    const left = Math.max(
      MARGIN,
      Math.min(button.right - WIDTH, window.innerWidth - WIDTH - MARGIN)
    );
    const below = button.bottom + 6;
    const top =
      below + height + MARGIN <= window.innerHeight
        ? below
        : Math.max(MARGIN, Math.min(button.top - 6 - height, window.innerHeight - height - MARGIN));
    setPos({ top, left });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      const target = event.target as Node;
      if (boxRef.current?.contains(target) || wrapRef.current?.contains(target)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  return (
    <>
      <span ref={wrapRef} className="inline-flex">
        <Button
          variant="ghost"
          size="xs"
          aria-label="How to read this plan"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          onClick={() => setOpen((was) => !was)}
          // The button's own Escape, for a view drawn with no keybinding dispatcher.
          onKeyDown={(event) => {
            if (event.key === 'Escape' && open) {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          data-testid="plan-legend"
        >
          <MdHelpOutline size={14} aria-hidden />
        </Button>
      </span>
      {open &&
        createPortal(
          <div
            ref={boxRef}
            id={id}
            role="dialog"
            aria-label="How to read this plan"
            className="fixed z-tooltip rounded border border-border bg-background-tertiary px-3 py-2 overflow-auto"
            style={{
              width: WIDTH,
              maxWidth: `calc(100vw - ${2 * MARGIN}px)`,
              maxHeight: `calc(100vh - ${2 * MARGIN}px)`,
              top: pos?.top ?? -9999,
              left: pos?.left ?? -9999,
              opacity: pos ? 1 : 0
            }}
            data-testid="plan-legend-box"
          >
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-12 leading-snug">
              {legendRows(plan).map((row) => (
                <div key={row.term} className="contents">
                  <dt className="font-medium" style={{ color: 'var(--color-foreground)' }}>
                    {/* A finding mark is drawn, with its word as its name. */}
                    {row.mark ? (
                      <span className="flex h-full items-center">
                        <FindingMark type={row.mark} size={14} />
                      </span>
                    ) : row.role ? (
                      <span style={{ color: ROLE_COLOR[row.role] }} data-role={row.role}>
                        {row.role === 'heat' && <HeatSwatch />}
                        {row.term}
                      </span>
                    ) : (
                      row.term
                    )}
                  </dt>
                  <dd style={{ color: 'var(--color-foreground-secondary)' }}>{row.meaning}</dd>
                </div>
              ))}
            </dl>
          </div>,
          document.body
        )}
    </>
  );
});
