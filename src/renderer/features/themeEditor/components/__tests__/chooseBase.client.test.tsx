import { ChooseBase } from '@renderer/features/themeEditor/components/chooseBase';
import {
  GENERATE_FORM_DEFAULTS,
  type GenerateFormState
} from '@renderer/features/themeEditor/themeEditorPanel.types';
import type { ThemeSeed } from '@renderer/theme/generate';
import { fireEvent, render, screen } from '@testing-library/react';
import React, { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

interface ColorInputProbeProps {
  label: string;
  value: string;
  onChange: (color: string) => void;
  recentColors: readonly string[];
  onColorUsed: (color: string) => void;
}

interface MenuItemProbe {
  id: string;
  label: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  separator?: boolean;
  shortcut?: string;
  onClick?: (e: unknown) => void;
}

const mocks = vi.hoisted(() => ({
  themes: undefined as unknown[] | undefined,
  prefersDark: true,
  colorInputs: [] as ColorInputProbeProps[]
}));

vi.mock('@kontsedal/olas-react', () => ({
  useQuery: () => ({ data: mocks.themes })
}));

vi.mock('@renderer/theme/useThemeReads', () => ({
  useThemeReads: () => ({ all: {} })
}));

vi.mock('@renderer/theme', () => ({
  useTheme: () => ({
    currentTheme: {
      fonts: { ui: 'Inter', mono: 'Consolas' },
      monaco: { source: 'custom', custom: { font: 'Consolas' } }
    }
  })
}));

vi.mock('@renderer/theme/defaults', () => ({
  getBuiltInThemes: () => [
    {
      id: 'midnight-ocean',
      name: 'Midnight Ocean',
      isBuiltIn: true,
      colors: {
        background: '#0b1622',
        primary: '#3ba7c4',
        secondary: '#2d8ba5',
        foreground: '#dbe6ef',
        error: '#f87171'
      }
    },
    // A theme whose colours are not plain strings — the preview must still render.
    { id: 'odd-theme', name: 'Odd Theme', isBuiltIn: true, colors: { background: { ref: 'x' } } }
  ]
}));

vi.mock('@renderer/features/themeEditor/components/colorInput', () => ({
  ColorInput: (props: ColorInputProbeProps) => {
    mocks.colorInputs.push(props);
    return React.createElement('input', {
      'aria-label': props.label,
      value: props.value,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => props.onChange(e.target.value)
    });
  }
}));

/**
 * The real `Menu` needs the feature-visibility context and portals to `document.body`; what
 * THIS file owns is the wiring — which items a card offers and what each one calls — so the
 * probe renders items as plain buttons. `components/menu` has its own suite.
 */
vi.mock('@renderer/components/menu', () => ({
  Menu: ({
    open,
    items,
    onClose
  }: {
    open: boolean;
    items: MenuItemProbe[];
    onClose: () => void;
  }) => {
    if (!open) return null;
    return React.createElement(
      'div',
      { 'data-testid': 'card-menu' },
      items
        .filter((item) => !item.separator)
        .map((item) =>
          React.createElement(
            'button',
            {
              key: item.id,
              'data-testid': `probe-${item.id}`,
              disabled: item.disabled,
              onClick: (e: unknown) => {
                item.onClick?.(e);
                onClose();
              }
            },
            typeof item.label === 'string' ? item.label : item.id,
            item.shortcut ?? ''
          )
        )
    );
  }
}));

const customTheme = (id: string, name: string) => ({
  id,
  name,
  isBuiltIn: false,
  config: {
    id,
    name,
    colors: {
      background: '#201020',
      primary: '#ff66cc',
      secondary: '#cc3399',
      foreground: '#f0e0f0',
      error: '#ff4444'
    }
  }
});

/**
 * A stateful harness: the component is controlled (the seed lives on the controller in the app),
 * so typing into the form only shows up if something feeds the change back in.
 */
function Harness({
  initialForm,
  ...props
}: Partial<React.ComponentProps<typeof ChooseBase>> & { initialForm?: GenerateFormState }) {
  const [form, setForm] = useState<GenerateFormState>(initialForm ?? GENERATE_FORM_DEFAULTS);
  return (
    <ChooseBase
      currentThemeId="midnight-ocean"
      onApplyTheme={vi.fn()}
      onCustomizeTheme={vi.fn()}
      onDuplicateTheme={vi.fn()}
      onExportTheme={vi.fn()}
      onDeleteTheme={vi.fn()}
      onGenerateTheme={vi.fn()}
      onPreviewGenerated={vi.fn()}
      onImportTheme={vi.fn()}
      recentColors={[]}
      onColorUsed={vi.fn()}
      {...props}
      generateForm={form}
      onGenerateFormChange={setForm}
    />
  );
}

const renderPanel = (
  props: Partial<React.ComponentProps<typeof ChooseBase>> & { initialForm?: GenerateFormState } = {}
) => {
  const spies = {
    onApplyTheme: vi.fn(),
    onCustomizeTheme: vi.fn(),
    onDuplicateTheme: vi.fn(),
    onExportTheme: vi.fn(),
    onDeleteTheme: vi.fn(),
    onGenerateTheme: vi.fn(),
    onPreviewGenerated: vi.fn(),
    onImportTheme: vi.fn()
  };
  const view = render(<Harness {...spies} {...props} />);
  return { ...view, ...spies };
};

/** The generate form sits behind New theme; most palette cases start by opening it. */
const openGenerateForm = () => fireEvent.click(screen.getByTestId('theme-new'));

/**
 * What `onGenerateTheme` was handed: the SEED. The theme itself is built by the controller
 * (`buildThemeFromSeed`), so what this file owns is which values the form collected. The build
 * has its own suite at `src/renderer/theme/__tests__/generate.client.test.ts`.
 */
const lastSeed = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as ThemeSeed;

describe('ChooseBase', () => {
  beforeEach(() => {
    mocks.themes = undefined;
    mocks.colorInputs.length = 0;
    window.matchMedia = ((query: string) => ({
      matches: mocks.prefersDark,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
      onchange: null
    })) as unknown as typeof window.matchMedia;
    mocks.prefersDark = true;
  });

  it('lists the built-in themes, marks the active one, and always shows the Custom section', () => {
    renderPanel();

    expect(screen.getByText('Built-in')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply theme Midnight Ocean' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Apply theme Odd Theme' })).toBeInTheDocument();
    // The Custom section stays even with no custom themes: the import tile lives there.
    expect(screen.getByText('Custom')).toBeInTheDocument();
    expect(screen.getByTestId('theme-import-tile')).toBeInTheDocument();
  });

  it('APPLIES the theme a card click lands on — never opens the editor', () => {
    const { onApplyTheme, onCustomizeTheme } = renderPanel();

    fireEvent.click(screen.getByRole('button', { name: 'Apply theme Midnight Ocean' }));

    expect(onApplyTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'midnight-ocean', name: 'Midnight Ocean' })
    );
    expect(onCustomizeTheme).not.toHaveBeenCalled();
  });

  it('shows saved custom themes, skipping rows with no usable config', () => {
    mocks.themes = [
      customTheme('custom-1', 'Hot Pink'),
      { id: 'built', name: 'Built In', isBuiltIn: true, config: {} },
      { id: 'broken', name: 'Broken', isBuiltIn: false, config: null }
    ];
    renderPanel();

    expect(screen.getByRole('button', { name: 'Apply theme Hot Pink' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Built In/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /Broken/ })).toBeNull();
  });

  it('offers a built-in card Customize a copy, Duplicate and Export — no Delete', () => {
    const { onCustomizeTheme, onExportTheme } = renderPanel();

    fireEvent.click(screen.getByLabelText('Theme actions for Midnight Ocean'));

    expect(screen.getByTestId('probe-customize')).toHaveTextContent('Customize a copy');
    expect(screen.getByTestId('probe-duplicate')).toBeInTheDocument();
    expect(screen.getByTestId('probe-export')).toBeInTheDocument();
    expect(screen.queryByTestId('probe-delete')).toBeNull();

    fireEvent.click(screen.getByTestId('probe-customize'));
    expect(onCustomizeTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'midnight-ocean' })
    );
    // The menu closed on click.
    expect(screen.queryByTestId('card-menu')).toBeNull();

    fireEvent.click(screen.getByLabelText('Theme actions for Midnight Ocean'));
    fireEvent.click(screen.getByTestId('probe-export'));
    expect(onExportTheme).toHaveBeenCalledWith(expect.objectContaining({ id: 'midnight-ocean' }));
  });

  it('offers a custom card Edit and a confirmed Delete, without applying it', () => {
    mocks.themes = [customTheme('custom-1', 'Hot Pink')];
    const { onCustomizeTheme, onDeleteTheme, onApplyTheme } = renderPanel();

    fireEvent.click(screen.getByLabelText('Theme actions for Hot Pink'));

    expect(screen.getByTestId('probe-customize')).toHaveTextContent('Edit');
    fireEvent.click(screen.getByTestId('probe-delete'));

    // The theme, not the id: the controller's confirm names it.
    expect(onDeleteTheme).toHaveBeenCalledWith(expect.objectContaining({ id: 'custom-1' }));
    expect(onApplyTheme).not.toHaveBeenCalled();
    expect(onCustomizeTheme).not.toHaveBeenCalled();
  });

  it('duplicates from the menu', () => {
    const { onDuplicateTheme } = renderPanel();
    fireEvent.click(screen.getByLabelText('Theme actions for Midnight Ocean'));
    const duplicate = screen.getByTestId('probe-duplicate');
    expect(duplicate).not.toBeDisabled();
    fireEvent.click(duplicate);
    expect(onDuplicateTheme).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'midnight-ocean' })
    );
  });

  it('imports from the labeled button and from the tile', () => {
    const { onImportTheme } = renderPanel();

    fireEvent.click(screen.getByTestId('theme-import'));
    fireEvent.click(screen.getByTestId('theme-import-tile'));

    expect(onImportTheme).toHaveBeenCalledTimes(2);
  });

  it('keeps the generate form behind New theme', () => {
    renderPanel();

    expect(screen.queryByTestId('theme-generate')).toBeNull();
    openGenerateForm();
    expect(screen.getByTestId('theme-generate')).toBeInTheDocument();
    // The toggle closes it again.
    fireEvent.click(screen.getByTestId('theme-new'));
    expect(screen.queryByTestId('theme-generate')).toBeNull();
  });

  // The form itself has its own suite (`newThemeForm.client.test.tsx`). What this file owns is that the
  // library mounts it behind New theme, and that collapsing it ends the live preview.

  it("hands the recent colours and their callback to every one of the form's pickers", () => {
    // A Brand colour set in the New theme form must reach the recent-colour list that the refine
    // step's pickers show.
    const onColorUsed = vi.fn();
    renderPanel({ recentColors: ['#123456'], onColorUsed });
    openGenerateForm();
    fireEvent.click(screen.getByTestId('theme-more-options').querySelector('summary')!);

    expect(mocks.colorInputs.length).toBeGreaterThan(0);
    for (const input of mocks.colorInputs) {
      expect(input.recentColors, input.label).toEqual(['#123456']);
      expect(input.onColorUsed, input.label).toBe(onColorUsed);
    }
  });

  it('paints nothing while the form is closed, and asks once it opens', () => {
    const { onPreviewGenerated } = renderPanel();
    // A closed form is not mounted, so it asks for nothing at all.
    expect(onPreviewGenerated).not.toHaveBeenCalled();

    openGenerateForm();
    expect(onPreviewGenerated).toHaveBeenLastCalledWith(
      expect.objectContaining({ brand: '#2cba7a', base: 'dark', style: 'balanced' })
    );
  });

  it('takes the preview down when the form is collapsed, and when the gallery goes away', () => {
    const { onPreviewGenerated, unmount } = renderPanel();
    openGenerateForm();
    expect(onPreviewGenerated).toHaveBeenLastCalledWith(expect.objectContaining({}));

    fireEvent.click(screen.getByTestId('theme-new'));
    expect(onPreviewGenerated).toHaveBeenLastCalledWith(null);

    fireEvent.click(screen.getByTestId('theme-new'));
    unmount();
    // The panel drops the gallery below its width floor without telling the controller, so the
    // take-down on unmount is the only thing that ends the paint there.
    expect(onPreviewGenerated).toHaveBeenLastCalledWith(null);
  });

  it('hands Generate the seed the form collected', () => {
    const { onGenerateTheme } = renderPanel();
    openGenerateForm();
    fireEvent.click(screen.getByTestId('theme-generate'));
    expect(lastSeed(onGenerateTheme)).toMatchObject({ brand: '#2cba7a', base: 'dark' });
  });
});
