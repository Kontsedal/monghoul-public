import { Menu } from '@renderer/components/menu/index';
import { toMenuSections } from '@renderer/workspace/menus/actionMenuSections';
import type { ActionMenuSection } from '@renderer/workspace/providers/actionMenu';
import { render, screen } from '@testing-library/react';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@renderer/featureVisibility/featureVisibilityContext', () => ({
  useFeatureVisibility: () => ({
    isVisible: () => true,
    isLoaded: true,
    visibility: {},
    setVisible: () => {}
  })
}));

/**
 * The logic menu model drawn for `Menu`: an icon token gets its icon, and every other field passes
 * through.
 */
describe('toMenuSections', () => {
  const onClick = vi.fn();
  const sections: ActionMenuSection[] = [
    {
      id: 'actions',
      title: 'Actions',
      items: [
        {
          id: 'monitor',
          label: 'Cluster Monitor',
          actionId: 'mongodb.clusterMonitor.open',
          onClick
        },
        {
          id: 'refresh',
          label: 'Refresh Databases',
          actionId: 'catalog.refresh',
          shortcut: 'F5',
          hint: 'Connects first',
          featureId: 'ctx.x'
        },
        {
          id: 'drop',
          label: 'Drop',
          danger: true,
          disabled: true,
          disabledReason: 'It is protected'
        },
        {
          id: 'snippets',
          label: 'Snippets',
          children: [
            { id: 'sep', label: '', separator: true },
            { id: 'custom', label: 'Customize...', icon: 'settings' },
            { id: 'plain', label: 'No icon', icon: 'open' }
          ]
        }
      ]
    }
  ];

  it('passes a row’s label and click through', () => {
    const [section] = toMenuSections(sections);
    expect(section!.items[0]!.label).toBe('Cluster Monitor');
    section!.items[0]!.onClick?.({} as never);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("draws a setting's row as an on-off row with a check mark", () => {
    const [section] = toMenuSections([
      { id: 'tree', items: [{ id: 'system', label: 'Show system schemas', checked: false }] }
    ]);
    expect(section!.items[0]).toEqual({
      id: 'system',
      label: 'Show system schemas',
      checked: false,
      checkbox: true
    });
  });

  it('passes every other field through, and draws an icon only for a known token', () => {
    const [section] = toMenuSections(sections);
    expect(section!.title).toBe('Actions');
    expect(section!.items[1]).toEqual({
      id: 'refresh',
      label: 'Refresh Databases',
      actionId: 'catalog.refresh',
      shortcut: 'F5',
      hint: 'Connects first',
      featureId: 'ctx.x'
    });
    expect(section!.items[2]).toEqual({
      id: 'drop',
      label: 'Drop',
      danger: true,
      disabled: true,
      disabledReason: 'It is protected'
    });
    const children = section!.items[3]!.children!;
    expect(children[0]).toEqual({ id: 'sep', label: '', separator: true });
    expect(isValidElement(children[1]!.icon)).toBe(true);
    expect(children[2]!.icon).toBeUndefined();
  });

  it('shows a hint beside the label, as the row’s description', () => {
    render(
      <Menu open onClose={() => {}} position={{ x: 0, y: 0 }} sections={toMenuSections(sections)} />
    );
    const row = screen.getByRole('menuitem', { name: 'Refresh Databases' });
    expect(row).toHaveTextContent('Connects first');
    const described = row.getAttribute('aria-describedby');
    expect(described).toBeTruthy();
    expect(document.getElementById(described!)).toHaveTextContent('Connects first');
  });
});
