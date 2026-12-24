/** The menu builder helpers in `components/menu/utils.ts`. */

import type { MenuItem } from '@renderer/components/menu/index';
import {
  buildMenuSections,
  createMenuItem,
  createMenuSection
} from '@renderer/components/menu/utils';
import { describe, expect, it, vi } from 'vitest';

describe('createMenuItem', () => {
  it('carries id and label, leaving every option undefined', () => {
    const item = createMenuItem('open', 'Open');

    expect(item).toMatchObject({ id: 'open', label: 'Open' });
    expect(item.icon).toBeUndefined();
    expect(item.disabled).toBeUndefined();
    expect(item.children).toBeUndefined();
  });

  it('passes every option through', () => {
    const onClick = vi.fn();
    const action = { icon: 'x', onClick: vi.fn(), label: 'Remove' };
    const children: MenuItem[] = [{ id: 'child', label: 'Child' }];

    const item = createMenuItem('open', 'Open', {
      icon: 'i',
      shortcut: '⌘O',
      disabled: true,
      onClick,
      danger: true,
      active: true,
      action,
      children,
      featureId: 'feature.open'
    });

    expect(item).toMatchObject({
      icon: 'i',
      shortcut: '⌘O',
      disabled: true,
      onClick,
      danger: true,
      active: true,
      action,
      featureId: 'feature.open'
    });
    expect(item.children).toBe(children);
  });
});

describe('createMenuSection / buildMenuSections', () => {
  it('wraps items into a section', () => {
    const items: MenuItem[] = [{ id: 'a', label: 'A' }];

    expect(createMenuSection('file', items)).toEqual({ id: 'file', items });
  });

  it('drops sections with no items', () => {
    const kept = createMenuSection('file', [{ id: 'a', label: 'A' }]);
    const empty = createMenuSection('edit', []);

    expect(buildMenuSections([kept, empty])).toEqual([kept]);
  });

  it('keeps a section holding only a separator, since it still has an item', () => {
    // `buildMenuSections` filters on length alone. Dropping separator-only sections is `Menu`'s own
    // job, and the two rules are deliberately different.
    const sepOnly = createMenuSection('edit', [{ id: 'sep', label: '', separator: true }]);

    expect(buildMenuSections([sepOnly])).toEqual([sepOnly]);
  });

  it('returns an empty list unchanged', () => {
    expect(buildMenuSections([])).toEqual([]);
  });
});
