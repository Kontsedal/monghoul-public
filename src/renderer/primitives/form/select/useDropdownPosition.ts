import { type RefObject, useCallback, useEffect, useState } from 'react';

/**
 * The `--z-dropdown` floor; happy-dom computes no styles, and `zIndexScale.client.test.ts` checks this
 * matches.
 */
const Z_DROPDOWN_FALLBACK = 2100;

function baseDropdownZ(): number {
  if (typeof window === 'undefined') return Z_DROPDOWN_FALLBACK;
  const raw = window.getComputedStyle(document.documentElement).getPropertyValue('--z-dropdown');
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? Z_DROPDOWN_FALLBACK : parsed;
}

/**
 * One above the highest z-index among the trigger's ancestors, so a portalled list clears any
 * popover it sits in. The scale's steps are 10 apart for this.
 */
function dropdownZIndexFor(trigger: HTMLElement | null): number {
  let highest = 0;
  for (let el = trigger?.parentElement ?? null; el && el !== document.body; el = el.parentElement) {
    const z = Number.parseInt(window.getComputedStyle(el).zIndex, 10);
    if (!Number.isNaN(z) && z > highest) highest = z;
  }
  return Math.max(baseDropdownZ(), highest + 1);
}

interface DropdownPosition {
  top: number;
  left: number;
  width: number;
  zIndex: number;
}

/** The space between the trigger and the list. */
const GAP = 4;
/** The space kept to each edge of the window. */
const EDGE = 8;

/** The list's top: on the side asked for, on the other side when it does not fit, in the window. */
function topOf(trigger: DOMRect, height: number, direction: 'up' | 'down'): number {
  const above = trigger.top - height - GAP;
  if (direction === 'up') return Math.max(EDGE, above);
  const below = trigger.bottom + GAP;
  const lowest = window.innerHeight - height - EDGE;
  if (below <= lowest) return below;
  return above >= EDGE ? above : lowest;
}

/** Whether an element scrolls its content, so the list has to follow it. */
const scrolls = (el: HTMLElement) =>
  ['auto', 'scroll', 'overlay'].includes(window.getComputedStyle(el).overflow);

/** Where the open list goes: beside its trigger, inside the window, and above its popover. */
export function useDropdownPosition({
  isOpen,
  direction,
  optionCount,
  containerRef,
  triggerRef,
  dropdownRef
}: {
  isOpen: boolean;
  direction: 'up' | 'down';
  optionCount: number;
  containerRef: RefObject<HTMLElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
  dropdownRef: RefObject<HTMLElement | null>;
}): DropdownPosition {
  const [position, setPosition] = useState<DropdownPosition>({
    top: 0,
    left: 0,
    width: 0,
    zIndex: Z_DROPDOWN_FALLBACK
  });

  const update = useCallback(() => {
    if (!isOpen || !triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    // The list's own height once it is drawn, and an estimate before.
    const drawn = dropdownRef.current?.getBoundingClientRect().height;
    const height = drawn ?? Math.min(240, optionCount * 32 + 8);
    const spaceBelow = window.innerHeight - rect.bottom;
    // Only with the real height: an estimate could put the list far above the trigger at first.
    const flips = drawn !== undefined && spaceBelow < Math.max(50, drawn) && rect.top > spaceBelow;
    setPosition({
      top: topOf(rect, height, flips ? 'up' : direction),
      left: Math.max(EDGE, Math.min(rect.left, window.innerWidth - rect.width - EDGE)),
      width: rect.width,
      zIndex: dropdownZIndexFor(triggerRef.current)
    });
  }, [isOpen, direction, optionCount, triggerRef, dropdownRef]);

  useEffect(() => {
    if (!isOpen) return;
    // Once when the list is in the page, and again when its height has settled.
    const timers = [setTimeout(update, 0), setTimeout(update, 10)];

    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    const scrollers: HTMLElement[] = [];
    let el = containerRef.current?.parentElement ?? null;
    for (; el && el !== document.body; el = el.parentElement) if (scrolls(el)) scrollers.push(el);
    for (const scroller of scrollers) scroller.addEventListener('scroll', update, true);

    return () => {
      for (const timer of timers) clearTimeout(timer);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
      for (const scroller of scrollers) scroller.removeEventListener('scroll', update, true);
    };
  }, [isOpen, update, containerRef]);

  return position;
}
