import { remeasureWhenFontsLoad } from '@renderer/editor/fontRemeasure';
import { describe, expect, it, vi } from 'vitest';

describe('remeasureWhenFontsLoad', () => {
  it('measures again after each font load, and not before one', () => {
    const fonts = new EventTarget();
    const remeasure = vi.fn();
    remeasureWhenFontsLoad(fonts, remeasure);
    expect(remeasure).not.toHaveBeenCalled();

    fonts.dispatchEvent(new Event('loadingdone'));
    fonts.dispatchEvent(new Event('loadingdone'));
    expect(remeasure).toHaveBeenCalledTimes(2);
  });

  it('does nothing where the document has no font set', () => {
    expect(() => remeasureWhenFontsLoad(undefined, vi.fn())).not.toThrow();
  });
});
