import { FIT_MIN_WIDTH_PX, reportContentHeight } from '@renderer/editor/contentHeight';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The content height the tab fits the editor to, measured at a real width. */

function fakeEditor(width: number, contentPx: number) {
  const layouts: Array<(layout: { contentWidth: number }) => void> = [];
  const state = { width, contentPx, disposed: 0 };
  const editor = {
    getTopForLineNumber: (line: number) => (line - 1) * 23,
    getContentHeight: () => state.contentPx,
    getLayoutInfo: () => ({ contentWidth: state.width }),
    onDidLayoutChange: (listener: (layout: { contentWidth: number }) => void) => {
      layouts.push(listener);
      return {
        dispose: () => {
          state.disposed += 1;
        }
      };
    }
  };
  const layout = (contentWidth: number, contentPx: number) => {
    state.width = contentWidth;
    state.contentPx = contentPx;
    for (const listener of layouts) listener({ contentWidth });
  };
  return { editor: editor as never, state, layout };
}

describe('reportContentHeight', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures one frame after the mount when the editor has a width', () => {
    const report = vi.fn();
    reportContentHeight(fakeEditor(800, 92).editor, report);
    expect(report).not.toHaveBeenCalled();
    vi.advanceTimersToNextFrame();
    expect(report).toHaveBeenCalledWith(92, 23);
  });

  it('waits for a real width: a narrow first layout wraps every character', () => {
    const report = vi.fn();
    const { editor, state, layout } = fakeEditor(0, 690);
    reportContentHeight(editor, report);
    vi.advanceTimersToNextFrame();
    expect(report).not.toHaveBeenCalled();
    layout(FIT_MIN_WIDTH_PX - 1, 400);
    vi.advanceTimersToNextFrame();
    expect(report).not.toHaveBeenCalled();
    layout(900, 92);
    vi.advanceTimersToNextFrame();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(92, 23);
    expect(state.disposed).toBe(1);
    // Once only: a later layout reports nothing.
    layout(1000, 46);
    vi.advanceTimersToNextFrame();
    expect(report).toHaveBeenCalledTimes(1);
  });
});
