/**
 * The viewport registry: how anything outside the editor component points at part of a buffer.
 *
 * Two things are worth pinning and neither is about Monaco: the answer when nobody is registered
 * (a reveal must report that it did nothing rather than throw), and the unregister guard, which
 * exists for a remount ordering React produces.
 */
import {
  clearEditorRevealersForTests,
  registerEditorRevealer,
  requestEditorReveal,
  revealInEditor,
  takeEditorReveal,
  unregisterEditorRevealer
} from '@renderer/editor/revealStore';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  clearEditorRevealersForTests();
});

describe('revealInEditor', () => {
  it('routes to the registered editor for that tab', () => {
    const reveal = vi.fn(() => true);
    registerEditorRevealer('tab-1', reveal);

    expect(revealInEditor('tab-1', 'dropDatabase')).toBe(true);
    expect(reveal).toHaveBeenCalledWith('dropDatabase');
  });

  /**
   * A tab with no editor in this window: closed, in the builder, or detached into another webview.
   * The caller shows the same message it shows for a needle the buffer does not contain, so these
   * answer the same way.
   */
  it('answers false for a tab nothing has registered', () => {
    expect(revealInEditor('tab-nobody', 'deleteMany')).toBe(false);
  });

  it('answers false when the editor says it could not find it', () => {
    registerEditorRevealer('tab-1', () => false);
    expect(revealInEditor('tab-1', 'deleteMany')).toBe(false);
  });

  /** An empty needle would match at position one and scroll to the top for no reason. */
  it('does not ask the editor to find nothing', () => {
    const reveal = vi.fn(() => true);
    registerEditorRevealer('tab-1', reveal);

    expect(revealInEditor('tab-1', '')).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
  });

  it('stops routing once the editor unregisters', () => {
    const reveal = vi.fn(() => true);
    registerEditorRevealer('tab-1', reveal);
    unregisterEditorRevealer('tab-1', reveal);

    expect(revealInEditor('tab-1', 'drop')).toBe(false);
    expect(reveal).not.toHaveBeenCalled();
  });

  /**
   * Unregister takes the function for a reason. A tab moved between panels remounts its editor, and
   * React can run the new component's mount effect before the old one's cleanup. An unconditional
   * delete there removes the live registration and leaves the tab unable to reveal anything.
   */
  it('keeps a newer registration when the old editor cleans up after it', () => {
    const old = vi.fn(() => true);
    const fresh = vi.fn(() => true);

    registerEditorRevealer('tab-1', old);
    registerEditorRevealer('tab-1', fresh); // remount: mount effect runs first…
    unregisterEditorRevealer('tab-1', old); // …then the old one's cleanup

    expect(revealInEditor('tab-1', 'drop')).toBe(true);
    expect(fresh).toHaveBeenCalledWith('drop');
    expect(old).not.toHaveBeenCalled();
  });
});

describe('requestEditorReveal', () => {
  it('hands the ask to the next editor of the tab once, and to no other tab', () => {
    // The builder's Edit in Code Editor asks before the code editor mounts.
    const locate = vi.fn((code: string) => code.indexOf('$facet'));
    requestEditorReveal('tab-1', locate);
    expect(takeEditorReveal('tab-2')).toBeUndefined();
    expect(takeEditorReveal('tab-1')).toBe(locate);
    expect(takeEditorReveal('tab-1')).toBeUndefined();
  });
});
