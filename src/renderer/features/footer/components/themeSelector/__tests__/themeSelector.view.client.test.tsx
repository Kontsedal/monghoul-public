import { ThemeSelectorView } from '@renderer/features/footer/components/themeSelector/themeSelector.view';
import type { ThemeSelectorController } from '@renderer/features/footer/components/themeSelector/themeSelector.view.types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';

function makeController(overrides: Partial<ThemeSelectorController> = {}): ThemeSelectorController {
  const previewMap = new Map([
    ['light', ['#ffffff', '#eeeeee']],
    ['dark', ['#111111', '#222222']],
    ['custom', ['#123456', '#abcdef']]
  ]);

  return {
    isOpen: false,
    menuPos: { bottom: 16, right: 24 },
    isLoading: false,
    currentThemeId: 'dark',
    currentThemeName: 'Dark',
    builtIn: [
      { id: 'light', name: 'Light', isBuiltIn: true },
      { id: 'dark', name: 'Dark', isBuiltIn: true }
    ],
    custom: [{ id: 'custom', name: 'Custom Night', isBuiltIn: false }],
    previewMap,
    buttonRef: createRef<HTMLButtonElement>(),
    menuRef: createRef<HTMLDivElement>(),
    toggleMenu: vi.fn(),
    handleThemeSelect: vi.fn(async () => {}),
    handleOpenEditor: vi.fn(),
    handleItemHoverEnter: vi.fn(),
    handleItemHoverLeave: vi.fn(),
    handleEditorHoverEnter: vi.fn(),
    handleEditorHoverLeave: vi.fn(),
    getPreviewColors: vi.fn((themeId) => previewMap.get(themeId) ?? []),
    ...overrides
  };
}

describe('ThemeSelectorView', () => {
  it('renders the closed trigger and delegates opening it', () => {
    const toggleMenu = vi.fn();
    render(<ThemeSelectorView controller={makeController({ toggleMenu })} />);

    const trigger = screen.getByRole('button', { name: 'Select theme' });
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(trigger).toHaveTextContent('Dark');
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument();

    fireEvent.click(trigger);

    expect(toggleMenu).toHaveBeenCalledOnce();
  });

  it('uses the fallback label and disables the trigger while themes load', () => {
    render(
      <ThemeSelectorView controller={makeController({ currentThemeName: '', isLoading: true })} />
    );

    const trigger = screen.getByRole('button', { name: 'Select theme' });
    expect(trigger).toHaveTextContent('Theme');
    expect(trigger).toBeDisabled();
  });

  it('renders the portal menu, previews, selection, and theme interactions', () => {
    const controller = makeController({ isOpen: true });
    render(<ThemeSelectorView controller={controller} />);

    const listbox = screen.getByRole('listbox');
    expect(listbox.parentElement).toBe(document.body);
    expect(listbox).toHaveStyle({ bottom: '16px', right: '24px' });
    expect(screen.getByText('Built-in')).toBeInTheDocument();
    expect(screen.getByText('Custom')).toBeInTheDocument();

    const light = within(listbox).getByRole('option', { name: 'Light' });
    const dark = within(listbox).getByRole('option', { name: 'Dark' });
    const custom = within(listbox).getByRole('option', { name: 'Custom Night' });
    expect(light).toHaveAttribute('aria-selected', 'false');
    expect(dark).toHaveAttribute('aria-selected', 'true');
    expect(custom.querySelector('.w-3')).toHaveStyle({ backgroundColor: '#123456' });
    expect(controller.getPreviewColors).toHaveBeenCalledWith('light');
    expect(controller.getPreviewColors).toHaveBeenCalledWith('dark');
    expect(controller.getPreviewColors).toHaveBeenCalledWith('custom');

    fireEvent.mouseEnter(light);
    fireEvent.mouseLeave(light);
    fireEvent.mouseEnter(dark);
    fireEvent.mouseLeave(dark);
    fireEvent.click(light);

    expect(controller.handleItemHoverEnter).toHaveBeenNthCalledWith(1, expect.anything(), false);
    expect(controller.handleItemHoverEnter).toHaveBeenNthCalledWith(2, expect.anything(), true);
    expect(controller.handleItemHoverLeave).toHaveBeenNthCalledWith(1, expect.anything(), false);
    expect(controller.handleItemHoverLeave).toHaveBeenNthCalledWith(2, expect.anything(), true);
    expect(controller.handleThemeSelect).toHaveBeenCalledWith('light');
  });

  it('delegates editor interactions and omits the custom section when it is empty', () => {
    const controller = makeController({ isOpen: true, custom: [] });
    render(<ThemeSelectorView controller={controller} />);

    expect(screen.queryByText('Custom')).not.toBeInTheDocument();
    const customize = screen.getByRole('button', { name: 'Customize Themes...' });

    fireEvent.mouseEnter(customize);
    fireEvent.mouseLeave(customize);
    fireEvent.click(customize);

    expect(controller.handleEditorHoverEnter).toHaveBeenCalledOnce();
    expect(controller.handleEditorHoverLeave).toHaveBeenCalledOnce();
    expect(controller.handleOpenEditor).toHaveBeenCalledOnce();
  });
});
