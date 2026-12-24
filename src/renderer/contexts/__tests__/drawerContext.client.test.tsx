import { DrawerProvider, useDrawer } from '@renderer/contexts/drawerContext';
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

function renderDrawer() {
  return renderHook(() => useDrawer(), { wrapper: DrawerProvider });
}

/**
 * ONE DRAWER AT A TIME: opening one closes whatever was open. Two 380px panels plus a sidebar
 * need 760px of chrome before any content, and every layout problem the drawers had came from the
 * second one. The state is still an array because callers read its length; it holds at most one
 * id.
 */
describe('DrawerContext (one at a time)', () => {
  it('starts with no open drawers', () => {
    const { result } = renderDrawer();
    expect(result.current.openDrawers).toEqual([]);
    expect(result.current.isOpen('app-menu')).toBe(false);
  });

  it('opening one closes the one before it', () => {
    const { result } = renderDrawer();
    act(() => result.current.openDrawer('theme-editor'));
    act(() => result.current.openDrawer('app-menu'));
    expect(result.current.isOpen('theme-editor')).toBe(false);
    expect(result.current.isOpen('app-menu')).toBe(true);
    expect(result.current.openDrawers).toEqual(['app-menu']);
  });

  it('never holds more than one, however many are opened', () => {
    const { result } = renderDrawer();
    for (const id of ['theme-editor', 'app-menu', 'mcp-activity', 'app-menu'] as const) {
      act(() => result.current.openDrawer(id));
    }
    expect(result.current.openDrawers).toEqual(['app-menu']);
  });

  it('opening an already-open drawer is idempotent', () => {
    const { result } = renderDrawer();
    act(() => result.current.openDrawer('app-menu'));
    act(() => result.current.openDrawer('app-menu'));
    expect(result.current.openDrawers).toEqual(['app-menu']);
  });

  it('closes only the drawer it is given', () => {
    // `closeDrawer` still takes an id: a drawer closes itself from its own header, and a stale
    // id arriving after the user opened something else must not close the new one.
    const { result } = renderDrawer();
    act(() => result.current.openDrawer('app-menu'));
    act(() => result.current.closeDrawer('theme-editor'));
    expect(result.current.isOpen('app-menu')).toBe(true);

    act(() => result.current.closeDrawer('app-menu'));
    expect(result.current.openDrawers).toEqual([]);
  });

  it('toggling one open drawer onto another swaps them', () => {
    const { result } = renderDrawer();
    act(() => result.current.openDrawer('theme-editor'));
    act(() => result.current.toggleDrawer('mcp-activity'));
    expect(result.current.openDrawers).toEqual(['mcp-activity']);
  });

  it('toggleDrawer opens then closes', () => {
    const { result } = renderDrawer();
    act(() => result.current.toggleDrawer('app-menu'));
    expect(result.current.isOpen('app-menu')).toBe(true);
    act(() => result.current.toggleDrawer('app-menu'));
    expect(result.current.isOpen('app-menu')).toBe(false);
  });
});
