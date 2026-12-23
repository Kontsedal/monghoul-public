import { RefineTheme } from '@renderer/features/themeEditor/components/refineTheme';
import { NO_MODIFIED_COLORS } from '@renderer/features/themeEditor/themeEditorPanel.colorFilter';
import { type ThemeAdjustments, ZERO_ADJUSTMENTS } from '@renderer/theme/adjustments';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeConfig } from '@renderer/theme/types';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  applyTheme: vi.fn(),
  /**
   * The three grouped keys are here because the real `derivePaletteColors` returns them. A mock
   * without them could not see `generateFromPalette` putting the theme's own `mongoTypes` and
   * `sections` back over the derived ones. `palette.client.test.ts` pins the real shape.
   */
  derivePalette: vi.fn(() => ({
    primary: '#123456',
    secondary: '#234567',
    background: '#111111',
    foreground: '#eeeeee',
    mongoTypes: { string: '#111222', number: '#333444' },
    chartColors: ['#555666'],
    sections: { resultViewer: { tableHeaderBorder: '#777888' } }
  })),
  emitFontChanged: vi.fn(),
  startFlash: vi.fn(),
  cancelFlash: vi.fn()
}));

vi.mock('@renderer/hooks/useAppEvents', () => ({
  useAppEvents: () => ({ themeEditorFontChanged: { emit: mocks.emitFontChanged } })
}));

vi.mock('@renderer/theme/palette', () => ({ derivePaletteColors: mocks.derivePalette }));

/** happy-dom measures nothing, so a case sets the width the filter row reads. */
const width = vi.hoisted(() => ({ small: false, breakpoints: [] as number[] }));
vi.mock('@renderer/hooks/useContainerWidth', () => ({
  useContainerWidth: (breakpoint: number) => {
    width.breakpoints.push(breakpoint);
    return { isSmall: width.small, width: width.small ? 220 : 340, containerRef: () => {} };
  }
}));

vi.mock('@renderer/theme/resolver', () => ({ applyThemeToDocument: mocks.applyTheme }));

vi.mock('@renderer/features/themeEditor/hooks/useColorHighlight', () => ({
  useColorHighlight: () => ({ startFlash: mocks.startFlash, cancelFlash: mocks.cancelFlash })
}));

vi.mock('@renderer/features/themeEditor/components/colorInput', () => ({
  ColorInput: ({
    label,
    value,
    onChange,
    onSwatchHoverStart,
    onSwatchHoverEnd,
    onActiveChange,
    recentColors,
    onColorUsed
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    onSwatchHoverStart?: (label: string, value: string) => void;
    onSwatchHoverEnd?: () => void;
    onActiveChange?: (active: boolean) => void;
    recentColors?: readonly string[];
    onColorUsed?: (color: string) => void;
  }) =>
    React.createElement(
      'button',
      {
        type: 'button',
        'aria-label': `color-${label}`,
        'data-value': value,
        'data-recent': recentColors?.join(' '),
        onDoubleClick: () => onColorUsed?.(value),
        onClick: () => onChange('#abcdef'),
        onMouseEnter: () => onSwatchHoverStart?.(label, value),
        onMouseLeave: () => onSwatchHoverEnd?.(),
        // The focus stands for the picker or the hex field being in use.
        onFocus: () => onActiveChange?.(true),
        onBlur: () => onActiveChange?.(false)
      },
      label
    )
}));

/**
 * The sliders' own behaviour lives in `adjustTheme` and the Slider primitive; this file owns only
 * the threading: the section exists, opens by default, and hands the props through.
 */
vi.mock('@renderer/features/themeEditor/components/adjustTheme', () => ({
  AdjustTheme: ({
    adjustments,
    onChange
  }: {
    adjustments: ThemeAdjustments;
    onChange: (adj: ThemeAdjustments) => void;
  }) =>
    React.createElement(
      'button',
      {
        type: 'button',
        'aria-label': 'adjust-probe',
        'data-hue': adjustments.hue,
        onClick: () => onChange({ ...adjustments, hue: 42 })
      },
      'adjust'
    )
}));

vi.mock('@renderer/features/themeEditor/components/fontPicker', () => ({
  FontPicker: ({
    label,
    value,
    onChange,
    monoOnly
  }: {
    label: string;
    value: string;
    onChange: (value: string) => void;
    monoOnly?: boolean;
  }) =>
    React.createElement(
      'button',
      {
        type: 'button',
        'aria-label': label,
        'data-value': value,
        'data-mono': monoOnly,
        onClick: () => onChange(label === 'Editor Font' ? 'JetBrains Mono' : 'Open Sans')
      },
      label
    )
}));

function makeTheme(overrides: Partial<ThemeConfig> = {}): ThemeConfig {
  return {
    id: 'test-theme',
    name: 'Test Theme',
    isBuiltIn: false,
    palette: { brand: '#00d474', background: '#18181c', foreground: '#e1e4e8' },
    colors: {
      primary: '#00d474',
      secondary: '#00a85c',
      background: '#18181c',
      foreground: '#e1e4e8',
      backgroundSecondary: '#1f1f25',
      backgroundTertiary: '#282830',
      foregroundSecondary: '#8b929e',
      foregroundTertiary: '#5c6370',
      border: '#32323c',
      borderHover: '#44444f',
      borderFocus: '#00d474',
      error: '#ef4444',
      warning: '#f59e0b',
      success: '#22c55e',
      info: '#3b82f6',
      action: '#00d474',
      actionText: '#000000',
      selection: '#2a3548',
      hover: '#24242c',
      active: '#16161a',
      disabled: '#5c6370',
      mongoTypes: { string: '#10b981' },
      sections: { resultViewer: { headerBackground: '#101010' } }
    },
    fonts: {
      family: 'Inter, sans-serif',
      sizes: {
        xs: '10px',
        sm: '12px',
        base: '14px',
        lg: '16px',
        xl: '18px',
        '2xl': '20px',
        '3xl': '24px'
      }
    },
    monaco: { source: 'preset', presetName: 'dark' },
    ...overrides
  } as ThemeConfig;
}

/** The Adjust props every render threads through; individual cases override what they probe. */
function renderRefine(
  theme: ThemeConfig,
  onChange: (t: ThemeConfig) => void,
  extra: Partial<React.ComponentProps<typeof RefineTheme>> = {}
) {
  const adjustSpies = {
    onChangeEnd: vi.fn(),
    onAdjustChange: vi.fn(),
    onAdjustCommit: vi.fn(),
    onResetAdjustments: vi.fn(),
    onColorUsed: vi.fn()
  };
  const view = render(
    <RefineTheme
      theme={theme}
      onChange={onChange}
      adjustments={ZERO_ADJUSTMENTS}
      contrastWarning={null}
      modifiedColorFields={NO_MODIFIED_COLORS}
      recentColors={[]}
      {...adjustSpies}
      {...extra}
    />
  );
  return { ...view, ...adjustSpies };
}

describe('RefineTheme', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('mounts the Adjust section open and threads the slider props through', () => {
    const onChange = vi.fn();
    const { onAdjustChange } = renderRefine(makeTheme(), onChange, {
      adjustments: { ...ZERO_ADJUSTMENTS, hue: 15 }
    });

    expect(screen.getByRole('button', { name: 'Adjust' })).toHaveAttribute('aria-expanded', 'true');
    const probe = screen.getByLabelText('adjust-probe');
    expect(probe).toHaveAttribute('data-hue', '15');
    fireEvent.click(probe);
    expect(onAdjustChange).toHaveBeenCalledWith({ ...ZERO_ADJUSTMENTS, hue: 42 });
    // A slider move goes through its own channel, never through the theme-change one.
    expect(onChange).not.toHaveBeenCalled();
  });

  it('opens the default sections, toggles collapsed groups, and highlights colors', () => {
    const onChange = vi.fn();
    renderRefine(makeTheme(), onChange);

    expect(screen.getByRole('button', { name: 'Typography' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(screen.getByRole('button', { name: 'Core' })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Surfaces' })).toHaveAttribute(
      'aria-expanded',
      'false'
    );
    const primary = screen.getByRole('button', { name: 'color-primary' });
    fireEvent.mouseEnter(primary);
    fireEvent.mouseLeave(primary);
    fireEvent.click(primary);
    expect(mocks.startFlash).toHaveBeenCalledWith('primary', '#00d474');
    expect(mocks.cancelFlash).toHaveBeenCalledOnce();
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ colors: expect.objectContaining({ primary: '#abcdef' }) }),
      undefined
    );
    expect(mocks.applyTheme).toHaveBeenCalledWith(onChange.mock.calls[0]![0]);

    const surfaces = screen.getByRole('button', { name: 'Surfaces' });
    fireEvent.mouseEnter(surfaces);
    fireEvent.mouseLeave(surfaces);
    fireEvent.click(surfaces);
    expect(screen.getByRole('button', { name: 'color-backgroundSecondary' })).toBeInTheDocument();
  });

  it('updates app and editor font families and emits editor-only changes', () => {
    const onChange = vi.fn();
    const theme = makeTheme();
    renderRefine(theme, onChange);

    expect(screen.getByRole('button', { name: 'Editor Font' })).toHaveAttribute(
      'data-value',
      'JetBrains Mono'
    );
    fireEvent.click(screen.getByRole('button', { name: 'App Font' }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: expect.objectContaining({ family: '"Open Sans", sans-serif' })
      })
    );

    fireEvent.click(screen.getByRole('button', { name: 'Editor Font' }));
    const editorTheme = onChange.mock.calls.at(-1)![0];
    expect(editorTheme.monaco.custom.font.family).toBe('"JetBrains Mono", monospace');
    expect(mocks.emitFontChanged).toHaveBeenCalledWith(editorTheme);
  });

  it('scales application fonts and clamps editor sizes with keyboard controls', () => {
    const onChange = vi.fn();
    renderRefine(makeTheme(), onChange);
    const inputs = screen.getAllByTitle<HTMLInputElement>('Use arrow keys to adjust');
    const appSize = inputs[0]!;
    const editorSize = inputs[1]!;

    fireEvent.change(appSize, { target: { value: '16px' } });
    expect(appSize).toHaveValue('16');
    fireEvent.keyDown(appSize, { key: 'Enter' });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: expect.objectContaining({
          sizes: expect.objectContaining({ xs: '11px', base: '16px', '3xl': '27px' })
        })
      })
    );

    fireEvent.keyDown(editorSize, { key: 'ArrowUp' });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        monaco: expect.objectContaining({
          custom: expect.objectContaining({ font: expect.objectContaining({ size: 14 }) })
        })
      })
    );
    fireEvent.change(editorSize, { target: { value: '8' } });
    fireEvent.keyDown(editorSize, { key: 'ArrowDown' });
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        monaco: expect.objectContaining({
          custom: expect.objectContaining({ font: expect.objectContaining({ size: 8 }) })
        })
      })
    );
  });

  it('steps font sizes with the +/- buttons, clamped at the ends', () => {
    const onChange = vi.fn();
    renderRefine(makeTheme(), onChange);

    fireEvent.click(screen.getByLabelText('Increase App Font Size'));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: expect.objectContaining({ sizes: expect.objectContaining({ base: '15px' }) })
      })
    );
    fireEvent.click(screen.getByLabelText('Decrease App Font Size'));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fonts: expect.objectContaining({ sizes: expect.objectContaining({ base: '14px' }) })
      })
    );
  });

  it('draws the font size steppers as the shared Button, with its focus ring', () => {
    renderRefine(makeTheme(), vi.fn());
    for (const id of ['theme-font-size-app-decrease', 'theme-font-size-app-increase']) {
      expect(screen.getByTestId(id), id).toHaveClass('focus:ring-1', 'enabled:hover:bg-hover');
      expect(screen.getByTestId(id), id).not.toHaveAttribute('style');
    }
  });

  it('holds a stepper disabled at its end of the range', () => {
    // The disabled state reads the THEME's value, so the fixture starts at the editor-size
    // maximum rather than being typed there (this render is uncontrolled).
    const themeAtMax = makeTheme({
      monaco: {
        source: 'custom',
        custom: { base: 'vs-dark', inherit: true, font: { family: 'JetBrains Mono', size: 28 } }
      }
    });
    renderRefine(themeAtMax, vi.fn());

    expect(screen.getByLabelText('Increase Editor Font Size')).toBeDisabled();
    expect(screen.getByLabelText('Decrease Editor Font Size')).toBeEnabled();
  });

  it('reverts invalid sizes and syncs drafts when the theme changes', () => {
    const onChange = vi.fn();
    const { rerender } = renderRefine(makeTheme(), onChange);
    let appSize = screen.getAllByTitle<HTMLInputElement>('Use arrow keys to adjust')[0]!;
    fireEvent.change(appSize, { target: { value: '99' } });
    fireEvent.blur(appSize);
    expect(appSize).toHaveValue('14');
    expect(onChange).not.toHaveBeenCalled();

    rerender(
      <RefineTheme
        theme={makeTheme({
          fonts: { ...makeTheme().fonts, sizes: { ...makeTheme().fonts.sizes, base: '18px' } }
        })}
        onChange={onChange}
        onChangeEnd={vi.fn()}
        adjustments={ZERO_ADJUSTMENTS}
        contrastWarning={null}
        onAdjustChange={vi.fn()}
        onAdjustCommit={vi.fn()}
        onResetAdjustments={vi.fn()}
        modifiedColorFields={NO_MODIFIED_COLORS}
        recentColors={[]}
        onColorUsed={vi.fn()}
      />
    );
    appSize = screen.getAllByTitle<HTMLInputElement>('Use arrow keys to adjust')[0]!;
    expect(appSize).toHaveValue('18');
  });

  it('updates type colors and regenerates the palette while preserving nested colors', () => {
    const onChange = vi.fn();
    const theme = makeTheme();
    renderRefine(theme, onChange);

    fireEvent.click(screen.getByRole('button', { name: /^Type Colors/ }));
    const mongoString = screen.getByRole('button', { name: 'color-string' });
    expect(mongoString).toHaveAttribute('data-value', '#10b981');
    fireEvent.click(mongoString);
    // The second argument is `live`, off for a finished value (see `ColorInput`).
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        colors: expect.objectContaining({
          mongoTypes: expect.objectContaining({ string: '#abcdef' })
        })
      }),
      undefined
    );

    fireEvent.click(screen.getByRole('button', { name: 'Regenerate from Palette' }));
    fireEvent.click(screen.getByRole('button', { name: 'color-brand' }));
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Colors' }));
    expect(mocks.derivePalette).toHaveBeenCalledWith(expect.objectContaining({ brand: '#abcdef' }));

    // "Regenerate all colors" means all of them. The derived `mongoTypes` and `sections` must
    // replace the theme's, or the button would move the base colours and leave every MongoDB type
    // colour and section colour alone. `mongoTypes` paints every value in every result view.
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        palette: expect.objectContaining({ brand: '#abcdef' }),
        colors: expect.objectContaining({
          primary: '#123456',
          mongoTypes: { string: '#111222', number: '#333444' },
          chartColors: ['#555666'],
          sections: { resultViewer: { tableHeaderBorder: '#777888' } }
        })
      })
    );
    // The derived groups replaced the theme's, rather than merging into them.
    expect(onChange).not.toHaveBeenLastCalledWith(
      expect.objectContaining({
        colors: expect.objectContaining({ mongoTypes: theme.colors.mongoTypes })
      })
    );
    // And the editor is regenerated with them: its base comes off the NEW background, and its
    // ground colours are the derived ones, so a palette moved to light cannot keep vs-dark.
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        monaco: expect.objectContaining({
          source: 'custom',
          custom: expect.objectContaining({
            base: 'vs-dark',
            colors: expect.objectContaining({
              'editor.background': '#111111',
              'editor.foreground': '#eeeeee'
            })
          })
        })
      })
    );
  });

  it('regenerates under high contrast when the box is checked, and without it when not', () => {
    renderRefine(makeTheme(), vi.fn());
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate from Palette' }));
    const highContrast = within(screen.getByTestId('theme-regenerate-high-contrast')).getByRole(
      'checkbox'
    );
    expect(highContrast).not.toBeChecked();

    fireEvent.click(highContrast);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Colors' }));
    expect(mocks.derivePalette).toHaveBeenLastCalledWith(
      expect.objectContaining({ highContrast: true })
    );

    fireEvent.click(highContrast);
    fireEvent.click(screen.getByRole('button', { name: 'Regenerate Colors' }));
    expect(mocks.derivePalette).toHaveBeenLastCalledWith(
      expect.objectContaining({ highContrast: undefined })
    );
  });

  it('uses fallback colors and default font sizes for incomplete theme values', () => {
    const theme = makeTheme({
      colors: { ...makeTheme().colors, primary: { ref: 'missing' } as never, mongoTypes: {} },
      fonts: { ...makeTheme().fonts, sizes: { ...makeTheme().fonts.sizes, base: 'invalid' } },
      monaco: { source: 'custom', custom: { base: 'vs-dark', inherit: true, font: {} } }
    });
    renderRefine(theme, vi.fn());

    expect(screen.getByRole('button', { name: 'color-primary' })).toHaveAttribute(
      'data-value',
      '#000000'
    );
    expect(screen.getAllByTitle<HTMLInputElement>('Use arrow keys to adjust')[0]).toHaveValue('14');
    fireEvent.click(screen.getByRole('button', { name: /^Type Colors/ }));
    // A type the theme does not keep shows the default theme's color, as the grid paints it.
    expect(screen.getByRole('button', { name: 'color-string' })).toHaveAttribute(
      'data-value',
      DEFAULT_THEME_VALUES.colors.mongoTypes?.string as string
    );
  });

  it("shows a theme's date and symbol colors for interval and other when it has none", () => {
    const theme = makeTheme({
      colors: {
        ...makeTheme().colors,
        mongoTypes: { date: '#aa0011', symbol: '#00bb22' }
      }
    });
    renderRefine(theme, vi.fn());
    fireEvent.click(screen.getByRole('button', { name: /^Type Colors/ }));
    expect(screen.getByRole('button', { name: 'color-interval' })).toHaveAttribute(
      'data-value',
      '#aa0011'
    );
    expect(screen.getByRole('button', { name: 'color-other' })).toHaveAttribute(
      'data-value',
      '#00bb22'
    );
  });

  describe('the colour filter', () => {
    // 49 colour fields in seven groups: the filter finds one without knowing its group.
    const search = () => screen.getByRole('textbox', { name: 'Filter colors' });

    it('shows only the matching fields, in open sections, and hides the other sections', () => {
      renderRefine(makeTheme(), vi.fn());

      fireEvent.change(search(), { target: { value: 'foreground' } });

      // Surfaces is closed at rest; a match inside it opens it.
      expect(screen.getByRole('button', { name: /^Surfaces/ })).toHaveAttribute(
        'aria-expanded',
        'true'
      );
      expect(screen.getByRole('button', { name: 'color-foreground' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'color-foregroundSecondary' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'color-primary' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Borders/ })).toBeNull();
      // Typography, Adjust and Regenerate hold no colour field to find.
      expect(screen.queryByRole('button', { name: 'Typography' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Adjust' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Regenerate from Palette' })).toBeNull();

      fireEvent.change(search(), { target: { value: '' } });
      expect(screen.getByRole('button', { name: 'Typography' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'color-primary' })).toBeInTheDocument();
    });

    it('opens a section again for each new search that finds fields in it', () => {
      // A section closed during one search must open again when the next search finds fields in it.
      renderRefine(makeTheme(), vi.fn());
      fireEvent.change(search(), { target: { value: 'foreground' } });
      const surfaces = () => screen.getByRole('button', { name: /^Surfaces/ });
      fireEvent.click(surfaces());
      expect(surfaces()).toHaveAttribute('aria-expanded', 'false');

      fireEvent.change(search(), { target: { value: 'foreground s' } });

      expect(surfaces()).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByRole('button', { name: 'color-foregroundSecondary' })).toBeInTheDocument();
    });

    it('finds a field by its hex value and a type colour by the uses it shows', () => {
      renderRefine(makeTheme(), vi.fn());

      fireEvent.change(search(), { target: { value: '#EF4444' } });
      expect(screen.getByRole('button', { name: 'color-error' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'color-warning' })).toBeNull();

      fireEvent.change(search(), { target: { value: 'string' } });
      expect(screen.getByRole('button', { name: 'color-string' })).toBeInTheDocument();
    });

    it('Modified only shows the fields the session changed', () => {
      renderRefine(makeTheme(), vi.fn(), {
        modifiedColorFields: { colors: new Set(['border']), types: new Set(['number']) }
      });

      fireEvent.click(screen.getByRole('checkbox', { name: 'Modified only' }));

      expect(screen.getByRole('button', { name: 'color-border' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'color-number' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'color-borderHover' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'color-string' })).toBeNull();
      expect(screen.getByRole('button', { name: /^Borders/ })).toHaveTextContent('(1)');
    });

    it('keeps the field being edited in the list until the edit ends', () => {
      // A drag or a typed hex moves the colour off a hex search at its first change. The field must
      // stay in the list until its drag end and its undo step.
      const onChange = vi.fn();
      const theme = makeTheme();
      const { rerender } = renderRefine(theme, onChange);
      fireEvent.change(search(), { target: { value: '#00d474' } });
      const primary = screen.getByRole('button', { name: 'color-primary' });

      fireEvent.focus(primary);
      const moved = { ...theme, colors: { ...theme.colors, primary: '#abcdef' } } as ThemeConfig;
      rerender(
        <RefineTheme
          theme={moved}
          onChange={onChange}
          onChangeEnd={vi.fn()}
          adjustments={ZERO_ADJUSTMENTS}
          contrastWarning={null}
          onAdjustChange={vi.fn()}
          onAdjustCommit={vi.fn()}
          onResetAdjustments={vi.fn()}
          modifiedColorFields={NO_MODIFIED_COLORS}
          recentColors={[]}
          onColorUsed={vi.fn()}
        />
      );
      expect(screen.getByRole('button', { name: 'color-primary' })).toBeInTheDocument();

      fireEvent.blur(screen.getByRole('button', { name: 'color-primary' }));
      expect(screen.queryByRole('button', { name: 'color-primary' })).toBeNull();
    });

    it('keeps a modified field being edited back to its start until the edit ends', () => {
      const theme = makeTheme();
      const props = {
        theme,
        onChange: vi.fn(),
        onChangeEnd: vi.fn(),
        adjustments: ZERO_ADJUSTMENTS,
        contrastWarning: null,
        onAdjustChange: vi.fn(),
        onAdjustCommit: vi.fn(),
        onResetAdjustments: vi.fn(),
        recentColors: [],
        onColorUsed: vi.fn()
      };
      const { rerender } = render(
        <RefineTheme
          {...props}
          modifiedColorFields={{ colors: new Set(['border']), types: new Set() }}
        />
      );
      fireEvent.click(screen.getByRole('checkbox', { name: 'Modified only' }));
      fireEvent.focus(screen.getByRole('button', { name: 'color-border' }));

      rerender(<RefineTheme {...props} modifiedColorFields={NO_MODIFIED_COLORS} />);
      expect(screen.getByRole('button', { name: 'color-border' })).toBeInTheDocument();

      fireEvent.blur(screen.getByRole('button', { name: 'color-border' }));
      expect(screen.queryByRole('button', { name: 'color-border' })).toBeNull();
    });

    it('hands the recent colours to the regeneration seeds as well as to the token fields', () => {
      const onColorUsed = vi.fn();
      renderRefine(makeTheme(), vi.fn(), { recentColors: ['#123456'], onColorUsed });
      fireEvent.click(screen.getByRole('button', { name: 'Regenerate from Palette' }));

      for (const name of ['brand', 'background', 'foreground', 'brandAlt', 'primary']) {
        for (const field of screen.getAllByRole('button', { name: `color-${name}` })) {
          expect(field, name).toHaveAttribute('data-recent', '#123456');
        }
      }
      fireEvent.doubleClick(screen.getByRole('button', { name: 'color-brandAlt' }));
      expect(onColorUsed).toHaveBeenCalledOnce();
    });

    it('stacks Modified only under the search below a measured width', () => {
      // Side by side at the drawer's narrowest, the check keeps its width and the search shrinks to
      // a few characters.
      width.small = true;
      try {
        renderRefine(makeTheme(), vi.fn());
        expect(width.breakpoints.at(-1)).toBe(300);
        expect(screen.getByTestId('theme-color-filter')).toHaveAttribute('data-stacked', 'true');
        expect(screen.getByTestId('theme-color-filter')).toHaveClass('flex-col');
      } finally {
        width.small = false;
      }
    });

    it('keeps the search and the check on one row at a normal width', () => {
      renderRefine(makeTheme(), vi.fn());
      expect(screen.getByTestId('theme-color-filter')).not.toHaveAttribute('data-stacked');
    });

    it('says so when nothing matches', () => {
      renderRefine(makeTheme(), vi.fn());

      fireEvent.click(screen.getByRole('checkbox', { name: 'Modified only' }));
      expect(screen.getByTestId('theme-color-filter-empty')).toHaveTextContent(
        'No color has changed in this session.'
      );

      fireEvent.change(search(), { target: { value: 'zzz' } });
      expect(screen.getByTestId('theme-color-filter-empty')).toHaveTextContent(
        'No color field matches the filter.'
      );
    });
  });
});
