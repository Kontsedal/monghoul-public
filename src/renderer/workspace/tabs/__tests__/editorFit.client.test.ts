import { fitEditorPanel, fitEditorPx } from '@renderer/workspace/tabs/editorFit';
import { describe, expect, it, vi } from 'vitest';

/**
 * The editor's height when a query tab opens: its code, at least four lines and at most half of the
 * tab.
 */
describe('fitEditorPx', () => {
  it('fits the code, with four lines at least and half the tab at most', () => {
    // One line of 19 px: four lines and the padding.
    expect(fitEditorPx(19, 19, 900)).toBe(4 * 19 + 12);
    // Ten lines fit as they are.
    expect(fitEditorPx(190, 19, 900)).toBe(202);
    // A long query takes half of the tab.
    expect(fitEditorPx(5000, 19, 900)).toBe(450);
    // A tab too short for four lines: half of it.
    expect(fitEditorPx(19, 19, 100)).toBe(50);
  });

  it('gives nothing for a tab with no height yet', () => {
    expect(fitEditorPx(19, 19, 0)).toBeNull();
    expect(fitEditorPx(19, 0, 900)).toBeNull();
  });

  it('resizes the panel from its share of the tab', () => {
    const panel = { getSize: () => ({ asPercentage: 45, inPixels: 405 }), resize: vi.fn() };
    expect(fitEditorPanel(panel, 19, 19)).toBe(true);
    // 405 px is 45%, so the tab is 900 px.
    expect(panel.resize).toHaveBeenCalledWith('88px');
    const hidden = { getSize: () => ({ asPercentage: 0, inPixels: 0 }), resize: vi.fn() };
    expect(fitEditorPanel(hidden, 19, 19)).toBe(false);
    expect(hidden.resize).not.toHaveBeenCalled();
    expect(fitEditorPanel(null, 19, 19)).toBe(false);
  });
});
