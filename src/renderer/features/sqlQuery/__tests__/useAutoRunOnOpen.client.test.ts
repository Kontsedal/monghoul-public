import { useAutoRunOnOpen } from '@renderer/features/sqlQuery/useAutoRunOnOpen';
import { markTabAsFreshlyCreated } from '@renderer/utils/freshTabs';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

/**
 * The run on open of a SQL draft: once, when a fresh tab shows with text; never for a tab with no
 * fresh mark, a hidden tab, empty text or a draft this build cannot read.
 */

const draft = (id: string, text = 'SELECT * FROM t', unavailable?: string) => ({
  id,
  request: { text },
  ...(unavailable ? { unavailable } : {})
});

describe('useAutoRunOnOpen', () => {
  it('runs a fresh tab once when it shows, and keeps the mark until then', () => {
    markTabAsFreshlyCreated('t1');
    const autoRun = vi.fn();
    const { rerender } = renderHook(
      ({ active }: { active: boolean }) => useAutoRunOnOpen(draft('t1'), active, autoRun),
      { initialProps: { active: false } }
    );
    // Hidden: no run, and the mark stays.
    expect(autoRun).not.toHaveBeenCalled();
    rerender({ active: true });
    expect(autoRun).toHaveBeenCalledTimes(1);
    rerender({ active: false });
    rerender({ active: true });
    expect(autoRun).toHaveBeenCalledTimes(1);
  });

  it('a mark that comes after the tab mounted runs it then, and a remount runs nothing', () => {
    const autoRun = vi.fn();
    // One record, as the tab's query holds it: only the mark can wake the hook.
    const record = draft('late');
    // The push that adds the tab mounts its view before the create's answer marks it.
    const first = renderHook(() => useAutoRunOnOpen(record, true, autoRun));
    expect(autoRun).not.toHaveBeenCalled();
    act(() => markTabAsFreshlyCreated('late'));
    expect(autoRun).toHaveBeenCalledTimes(1);
    first.unmount();
    // A drag to another panel mounts the view again: the mark is spent, so nothing runs.
    renderHook(() => useAutoRunOnOpen(record, true, autoRun));
    expect(autoRun).toHaveBeenCalledTimes(1);
  });

  it('a tab with no fresh mark (restored, or made in another window) never runs', () => {
    const autoRun = vi.fn();
    renderHook(() => useAutoRunOnOpen(draft('restored'), true, autoRun));
    expect(autoRun).not.toHaveBeenCalled();
  });

  it('empty text and an unreadable draft do not run, and do not spend the mark', () => {
    markTabAsFreshlyCreated('t2');
    const autoRun = vi.fn();
    const { rerender } = renderHook(
      ({ text }: { text: string }) => useAutoRunOnOpen(draft('t2', text), true, autoRun),
      { initialProps: { text: '   ' } }
    );
    expect(autoRun).not.toHaveBeenCalled();
    rerender({ text: 'SELECT 1' });
    expect(autoRun).toHaveBeenCalledTimes(1);
    markTabAsFreshlyCreated('t3');
    const other = vi.fn();
    renderHook(() => useAutoRunOnOpen(draft('t3', 'SELECT 1', 'version'), true, other));
    expect(other).not.toHaveBeenCalled();
  });
});
