/**
 * The TableView's pure helpers, for the branches `tableView.controller.client.test.ts` does not reach:
 * the Extended-JSON `$date` in its `{$numberLong}` form, which is what the driver sends for a
 * date outside the ISO-string window, in both the display and the sort reader; and
 * `computePopoverPosition`, which decides whether a hover popover opens downward or flips above
 * the cell, and reads `window`.
 */

import {
  computePopoverPosition,
  getCellDisplayText,
  getSortValue
} from '@renderer/results/views/tableView/tableView.helpers';
import { afterEach, describe, expect, it } from 'vitest';

/** A `DOMRect`-shaped literal — only the four edges are read. */
const rect = (top: number, bottom: number, left: number): DOMRect =>
  ({ top, bottom, left, right: left + 100, width: 100, height: bottom - top }) as DOMRect;

describe('getSortValue — Extended JSON', () => {
  it('reads a $date carried as {$numberLong} as its epoch number', () => {
    // The driver sends this form for dates outside the ISO-string window, and sorting on the
    // string `"[object Object]"` is what the branch exists to prevent.
    expect(getSortValue({ $date: { $numberLong: '1700000000000' } })).toBe(1700000000000);
  });

  it('reads an ISO-string $date as the string, which sorts lexicographically', () => {
    expect(getSortValue({ $date: '2026-08-23T10:00:00.000Z' })).toBe('2026-08-23T10:00:00.000Z');
  });

  it('reads each numeric wrapper as a number', () => {
    expect(getSortValue({ $numberInt: '42' })).toBe(42);
    expect(getSortValue({ $numberDouble: '1.5' })).toBe(1.5);
    expect(getSortValue({ $numberDecimal: '1.25' })).toBe(1.25);
  });

  it('falls back to the stringified payload for a wrapper it has no rule for', () => {
    expect(getSortValue({ $symbol: 'sym' })).toBe('sym');
    expect(getSortValue({ $undefined: true })).toBe('true');
  });

  it('stringifies a $date whose payload is neither a string nor {$numberLong}', () => {
    // Falls out of the `$date` branch into the wrapper fallback, so it sorts as TEXT rather
    // than as an epoch. Only reachable from a hand-written document: neither canonical
    // (`{$numberLong}`) nor relaxed (ISO string) Extended JSON emits a bare number here.
    expect(getSortValue({ $date: 1700000000000 })).toBe('1700000000000');
  });

  it('answers null for values with no sortable primitive', () => {
    expect(getSortValue([1, 2, 3])).toBeNull();
    expect(getSortValue({ nested: { a: 1 } })).toBeNull();
  });
});

describe('getCellDisplayText — Extended JSON', () => {
  it('quotes an $oid so it reads as the id string it is', () => {
    expect(getCellDisplayText({ $oid: '507f1f77bcf86cd799439011' })).toBe(
      '"507f1f77bcf86cd799439011"'
    );
  });

  it('renders an ISO-string $date verbatim', () => {
    expect(getCellDisplayText({ $date: '2026-08-23T10:00:00.000Z' })).toBe(
      '2026-08-23T10:00:00.000Z'
    );
  });

  it('renders a {$numberLong} $date as an ISO string', () => {
    expect(getCellDisplayText({ $date: { $numberLong: '1700000000000' } })).toBe(
      new Date(1700000000000).toISOString()
    );
  });

  it('stringifies a $date payload of any other shape rather than throwing', () => {
    expect(getCellDisplayText({ $date: 1700000000000 })).toBe('1700000000000');
  });

  it('renders other wrappers as their payload, and a null payload as empty', () => {
    expect(getCellDisplayText({ $numberLong: '9007199254740993' })).toBe('9007199254740993');
    expect(getCellDisplayText({ $symbol: null })).toBe('');
  });

  it('summarises plain containers by size', () => {
    expect(getCellDisplayText({ a: 1, b: 2 })).toBe('Object{2}');
    expect(getCellDisplayText([1, 2, 3])).toBe('Array[3]');
  });

  it('distinguishes an absent value from a null one', () => {
    expect(getCellDisplayText(undefined)).toBe('—');
    expect(getCellDisplayText(null)).toBe('null');
  });
});

describe('computePopoverPosition', () => {
  const original = { w: window.innerWidth, h: window.innerHeight };

  const setViewport = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { value: width, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: height, configurable: true });
  };

  afterEach(() => setViewport(original.w, original.h));

  it('opens below the cell when the 360px panel fits', () => {
    setViewport(1200, 900);
    // bottom 100 + 4 gap + 360 = 464 < 900, so downward with no flip.
    expect(computePopoverPosition(rect(80, 100, 200))).toEqual({ top: 104, left: 200 });
  });

  it('flips above the cell when the panel would run off the bottom', () => {
    setViewport(1200, 500);
    // bottom 200 + 4 + 360 = 564 > 500 → anchored by `bottom`, and `top` drops out.
    expect(computePopoverPosition(rect(180, 200, 200))).toEqual({
      top: undefined,
      bottom: 500 - 180 + 4,
      left: 200
    });
  });

  it('pulls a right-edge cell back so the 520px panel stays on screen', () => {
    setViewport(1000, 900);
    expect(computePopoverPosition(rect(80, 100, 900))).toEqual({
      top: 104,
      left: 1000 - 520 - 8
    });
  });

  it('never places the panel closer than 8px to the top or left edge', () => {
    setViewport(400, 900);
    // left would be -50, and the right-edge clamp would make it 400-520-8 = -128.
    expect(computePopoverPosition(rect(0, 2, -50))).toEqual({ top: 8, left: 8 });
  });
});
