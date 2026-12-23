/**
 * The hover handlers: logic that is the bridge's, kept as a pure helper. `extractPreviewColors`
 * lives in `theme/preview.ts`; see `src/renderer/theme/__tests__/preview.client.test.ts`.
 */

import {
  applyEditorHoverEnter,
  applyEditorHoverLeave,
  applyItemHoverEnter,
  applyItemHoverLeave,
  type HoverTarget
} from '@renderer/features/footer/components/themeSelector/themeSelector.helpers';
import { describe, expect, it } from 'vitest';

const target = (): HoverTarget => ({ style: { backgroundColor: '', color: '' } });

describe('hover handlers', () => {
  it('highlights an inactive theme row and clears it again', () => {
    const el = target();

    applyItemHoverEnter(el, false);
    expect(el.style.backgroundColor).toBe('var(--color-hover)');

    applyItemHoverLeave(el, false);
    expect(el.style.backgroundColor).toBe('transparent');
  });

  it('leaves the active row alone in both directions', () => {
    // The active row is painted with `--color-selection` by the view; a hover write would
    // erase the selection and a leave write would erase it permanently.
    const el = target();
    el.style.backgroundColor = 'var(--color-selection)';

    applyItemHoverEnter(el, true);
    applyItemHoverLeave(el, true);

    expect(el.style.backgroundColor).toBe('var(--color-selection)');
  });

  it('moves both colours on the customize button', () => {
    const el = target();

    applyEditorHoverEnter(el);
    expect(el.style.backgroundColor).toBe('var(--color-hover)');
    expect(el.style.color).toBe('var(--color-foreground)');

    applyEditorHoverLeave(el);
    expect(el.style.backgroundColor).toBe('var(--color-background-secondary)');
    expect(el.style.color).toBe('var(--color-foreground-secondary)');
  });
});
