import { pickSide, shiftInside } from '@renderer/utils/placement';
import { describe, expect, it } from 'vitest';

/** The side rule and the clamp the menu and the anchored editor share. */
describe('pickSide', () => {
  const below = (room: number) => ({ side: 'below' as const, room });
  const above = (room: number) => ({ side: 'above' as const, room });

  it('keeps the preferred side when the box fits there, also exactly', () => {
    expect(pickSide(200, below(200), above(600))).toBe('below');
  });

  it('takes the other side when the box does not fit and that side has more room', () => {
    expect(pickSide(200, below(100), above(150))).toBe('above');
  });

  it('keeps the preferred side when the other side has no more room', () => {
    expect(pickSide(200, below(100), above(100))).toBe('below');
    expect(pickSide(200, below(100), above(60))).toBe('below');
  });
});

describe('shiftInside', () => {
  it('does not move a box that is inside the span less the inset', () => {
    expect(shiftInside(8, 100, 0, 200, 8)).toBe(0);
    expect(shiftInside(92, 100, 0, 200, 8)).toBe(0);
  });

  it('moves a box back from the high edge, and forward from the low edge', () => {
    expect(shiftInside(150, 100, 0, 200, 8)).toBe(-58);
    expect(shiftInside(-20, 100, 0, 200, 8)).toBe(28);
  });

  it('keeps the low edge of a box longer than the span inside', () => {
    expect(shiftInside(50, 300, 0, 200, 8)).toBe(-42);
  });
});
