import { caretBoundary } from '@renderer/components/tabs/caretBoundary';
import { describe, expect, it } from 'vitest';

/**
 * The off-by-one that separates the two drag cases.
 *
 * A tab arriving from another panel is not in the receiving strip, so its target slot is already a
 * boundary between the tabs on screen. A tab being reordered inside its own strip is still on
 * screen — ghosted where it started — so the `arrayMove` destination has to be converted before it
 * can be drawn among them. Get this wrong by one and the caret sits on the wrong side of a tab,
 * which is worse than no caret: it promises a placement the drop will not honour.
 */
describe('caretBoundary', () => {
  // The strip is [a, b, c] throughout, with indices 0, 1, 2.

  it('puts the caret after the target when dragging rightward', () => {
    // a → c means a ends up last, so the caret belongs past c, at boundary 3.
    expect(caretBoundary(0, 2)).toBe(3);
    // a → b means [b, a, c], so the caret sits between b and c.
    expect(caretBoundary(0, 1)).toBe(2);
  });

  it('puts the caret before the target when dragging leftward', () => {
    // c → a means [c, a, b]: the caret goes at the very front, and no shift applies because
    // nothing between the origin and the destination moved past the tab being dragged.
    expect(caretBoundary(2, 0)).toBe(0);
    expect(caretBoundary(2, 1)).toBe(1);
  });

  it('returns null for a move that changes nothing', () => {
    // The state every drag passes through on the way somewhere else. A caret pressed against the
    // ghost of the tab under your cursor is noise.
    expect(caretBoundary(0, 0)).toBeNull();
    expect(caretBoundary(2, 2)).toBeNull();
  });

  it('returns null when either index is missing', () => {
    // `findIndex` misses are how this is reached — a strip that changed shape mid-drag.
    expect(caretBoundary(-1, 1)).toBeNull();
    expect(caretBoundary(1, -1)).toBeNull();
  });

  it('agrees with what the reorder actually does', () => {
    // The property that matters: the boundary the caret draws is where the tab lands. Modelled
    // against the same splice `handleDragEnd` performs.
    const strip = ['a', 'b', 'c', 'd'];
    for (let oldIndex = 0; oldIndex < strip.length; oldIndex++) {
      for (let newIndex = 0; newIndex < strip.length; newIndex++) {
        const boundary = caretBoundary(oldIndex, newIndex);
        if (boundary === null) continue;

        const moved = [...strip];
        const [lifted] = moved.splice(oldIndex, 1);
        moved.splice(newIndex, 0, lifted!);

        // Reading the caret literally: drop the dragged tab into the gap the caret marks, counting
        // gaps among the tabs as they are displayed (the ghost included), then remove the ghost.
        const asDrawn = [...strip];
        asDrawn.splice(boundary, 0, '|');
        const landed = asDrawn.filter((id) => id !== strip[oldIndex]);
        landed[landed.indexOf('|')] = strip[oldIndex]!;

        expect(landed).toEqual(moved);
      }
    }
  });
});
