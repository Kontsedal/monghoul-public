/**
 * The New theme form: what it collects, and when it asks for a paint.
 *
 * What it BUILDS is not this file's: the form hands the controller a seed and
 * `buildThemeFromSeed` turns it into a theme (`src/renderer/theme/__tests__/generate.client.test.ts`).
 * What it PAINTS is the controller's half. This file owns the seed and the timing of the asks.
 */
import { NewThemeForm } from '@renderer/features/themeEditor/components/newThemeForm';
import {
  GENERATE_FORM_DEFAULTS,
  type GenerateFormState
} from '@renderer/features/themeEditor/themeEditorPanel.types';
import { deriveSeedTheme, resolveSeedSurface, type ThemeSeed } from '@renderer/theme/generate';
import { fireEvent, render, screen, within } from '@testing-library/react';
import React, { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface ColorInputProbeProps {
  label: string;
  value: string;
  onChange: (color: string) => void;
}

const mocks = vi.hoisted(() => ({ prefersDark: true }));

/** A plain input named by its label, so a case can read and type the value. */
vi.mock('@renderer/features/themeEditor/components/colorInput', () => ({
  ColorInput: (props: ColorInputProbeProps) =>
    React.createElement('input', {
      'aria-label': props.label,
      value: props.value,
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => props.onChange(e.target.value)
    })
}));

/**
 * A stateful harness: the form is CONTROLLED (its state lives on the controller in the app), so
 * a change only shows up if something feeds it back in. `onFormChange` is spied as well.
 */
function Harness({
  initialForm,
  onFormChange,
  ...props
}: Omit<React.ComponentProps<typeof NewThemeForm>, 'form' | 'onFormChange'> & {
  initialForm: GenerateFormState;
  onFormChange: (state: GenerateFormState) => void;
}) {
  const [form, setForm] = useState<GenerateFormState>(initialForm);
  return (
    <NewThemeForm
      {...props}
      form={form}
      onFormChange={(next) => {
        onFormChange(next);
        setForm(next);
      }}
    />
  );
}

const OPEN: GenerateFormState = { ...GENERATE_FORM_DEFAULTS, open: true };

const renderForm = (form: Partial<GenerateFormState> = {}) => {
  const spies = {
    onGenerate: vi.fn(),
    onPreview: vi.fn(),
    onFormChange: vi.fn(),
    recentColors: [] as string[],
    onColorUsed: vi.fn()
  };
  const view = render(<Harness {...spies} initialForm={{ ...OPEN, ...form }} />);
  return { ...view, ...spies };
};

/** What `onGenerate` was handed last: the SEED. */
const lastSeed = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)?.[0] as ThemeSeed;
const generate = () => fireEvent.click(screen.getByTestId('theme-generate'));
const box = (testId: string) => within(screen.getByTestId(testId)).getByRole('checkbox');

/** Choose an option in one of the real `Select`s by its value. */
const choose = (testId: string, value: string) => {
  fireEvent.click(within(screen.getByTestId(testId)).getByRole('combobox'));
  fireEvent.click(screen.getByTestId(`${testId}-option-${value}`));
};

const DEFAULT_SEED: ThemeSeed = {
  brand: '#2cba7a',
  base: 'dark',
  style: 'balanced',
  harmony: 'auto',
  temperature: 'brand',
  highContrast: false,
  background: '',
  foreground: '',
  accent: ''
};

describe('NewThemeForm', () => {
  beforeEach(() => {
    mocks.prefersDark = true;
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
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hands the controller the seed it collected, with every auto colour left empty', () => {
    const { onGenerate } = renderForm();
    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: '#ff0000' } });
    generate();

    // The colours stay EMPTY while they are auto. The seed says what the user chose;
    // `buildThemeFromSeed` fills the rest in, so the form has one thing to remember.
    expect(lastSeed(onGenerate)).toEqual({ ...DEFAULT_SEED, brand: '#ff0000' });
  });

  it('renders from the form it is handed — how Back finds it as it was left', () => {
    renderForm({
      brand: '#ff0000',
      base: 'black',
      style: 'mono',
      background: '#050506',
      moreOpen: true
    });

    expect(screen.getByLabelText('Brand')).toHaveValue('#ff0000');
    expect(screen.getByLabelText('Background')).toHaveValue('#050506');
    expect(screen.getByRole('radio', { name: 'Mono' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Black' })).toBeChecked();
    expect(within(screen.getByTestId('theme-surfaces')).getByRole('combobox')).toHaveTextContent(
      'Custom colour'
    );
  });

  it('starts on the base the OS prefers', () => {
    const first = renderForm();
    /*
     * `radio` and `toBeChecked()`: the base is a `SegmentedGroup`, whose segments are real radio
     * inputs, so the chosen one is `checked`, which is what a radio group means.
     */
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeChecked();
    first.unmount();

    mocks.prefersDark = false;
    renderForm();
    expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
  });

  it('offers the four bases, and a base click drops a hand-picked background and text', () => {
    // A Dark background, so the Dim click below is a change and the radio fires.
    const { onGenerate } = renderForm({ background: '#101820', foreground: '#fafafa' });
    for (const name of ['Light', 'Dim', 'Dark', 'Black']) {
      expect(screen.getByRole('radio', { name })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('radio', { name: 'Dim' }));
    generate();

    expect(lastSeed(onGenerate)).toMatchObject({ base: 'dim', background: '', foreground: '' });
  });

  it('draws one tile per style and carries the chosen tile into the seed', () => {
    const { onGenerate } = renderForm();
    const group = screen.getByRole('radiogroup', { name: 'Generation style' });
    expect(within(group).getAllByRole('radio')).toHaveLength(5);

    fireEvent.click(screen.getByRole('radio', { name: 'Tonal' }));
    generate();

    expect(lastSeed(onGenerate).style).toBe('tonal');
    // The chosen style's sentence sits under the tiles, because a tile says one word.
    expect(screen.getByText('The whole workspace leans into the brand')).toBeInTheDocument();
  });

  /*
   * Every tile is its own exact theme. A tile that borrowed the chosen style's fitted ground would
   * show `#444444` for Soft on a custom `#555555` with Balanced chosen, while choosing Soft gives
   * `#545454`.
   */
  it('draws every style tile on the ground that style really gets', () => {
    const hex = (value: string) => {
      const rgb = value.match(/\d+/g);
      return value.startsWith('#')
        ? value.toLowerCase()
        : `#${(rgb ?? [])
            .slice(0, 3)
            .map((n) => Number(n).toString(16).padStart(2, '0'))
            .join('')}`;
    };
    renderForm({ moreOpen: true, background: '#555555' });
    for (const [label, style] of [
      ['Balanced', 'balanced'],
      ['Vibrant', 'vibrant'],
      ['Soft', 'soft'],
      ['Tonal', 'tonal'],
      ['Mono', 'mono']
    ] as const) {
      const tile = screen.getByRole('radio', { name: label }).nextElementSibling as HTMLElement;
      const preview = tile.querySelector('[aria-hidden="true"]') as HTMLElement;
      const exact = deriveSeedTheme({ ...DEFAULT_SEED, background: '#555555', style }).palette
        .background;
      expect({ style, shown: hex(preview.style.backgroundColor) }).toEqual({ style, shown: exact });
    }
  });

  it('sets the brand from a swatch, and marks the chosen one', () => {
    const { onGenerate } = renderForm();
    expect(screen.getByTestId('theme-swatch-2cba7a')).toHaveAttribute('aria-pressed', 'true');

    fireEvent.click(screen.getByTestId('theme-swatch-8b5cf6'));
    generate();

    expect(lastSeed(onGenerate).brand).toBe('#8b5cf6');
    expect(screen.getByTestId('theme-swatch-8b5cf6')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('theme-swatch-2cba7a')).toHaveAttribute('aria-pressed', 'false');
  });

  it('Surprise me draws a new brand and keeps the base and high contrast', () => {
    const { onGenerate } = renderForm({ base: 'black', highContrast: true, accent: '#ff0000' });
    vi.spyOn(Math, 'random').mockReturnValue(0.6);

    fireEvent.click(screen.getByTestId('theme-surprise'));
    generate();

    const seed = lastSeed(onGenerate);
    expect(seed.brand).not.toBe('#2cba7a');
    expect(seed).toMatchObject({ base: 'black', highContrast: true, accent: '' });
  });

  it('carries high contrast into the seed, and says what it raises and where', () => {
    const { onGenerate } = renderForm();
    // Not "everything to 7:1": the tertiary surface keeps 4.5 and the charts keep their targets.
    expect(screen.getByTestId('theme-high-contrast')).toHaveTextContent(
      'Text and syntax colours reach 7:1 on the main surfaces'
    );
    fireEvent.click(box('theme-high-contrast'));
    generate();
    expect(lastSeed(onGenerate).highContrast).toBe(true);
  });

  describe('More options', () => {
    it('keeps its open state on the form, so it survives the step round-trip', () => {
      const { onFormChange } = renderForm();
      fireEvent.click(within(screen.getByTestId('theme-more-options')).getByText('More options'));
      expect(onFormChange).toHaveBeenLastCalledWith(expect.objectContaining({ moreOpen: true }));
    });

    /*
     * It names only what is not on Auto, because a 380px drawer cuts a longer line off.
     */
    it('says what is inside while it is closed, in the fewest words', () => {
      const { unmount } = renderForm();
      expect(screen.getByText('All on Auto')).toBeInTheDocument();
      unmount();

      renderForm({ harmony: 'triadic', temperature: 'warm' });
      expect(screen.getByText('Triadic accent · Warm surfaces')).toBeInTheDocument();
    });

    it('folds every custom colour into one short phrase', () => {
      renderForm({ accent: '#ff00aa', background: '#101820', foreground: '#fafafa' });
      expect(screen.getByText('Custom accent, background, text')).toBeInTheDocument();
    });

    /*
     * A mid grey cannot carry text, so the palette moves it, and the line under the field says
     * where to, the same way the brand line does.
     */
    it('says a mid-grey background was moved, and to what', () => {
      renderForm({ moreOpen: true, background: '#101820' });
      expect(screen.getByTestId('theme-background-note')).toHaveTextContent(
        'Every surface in the theme is shaded from this colour'
      );
      fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#777777' } });
      expect(screen.getByTestId('theme-background-note')).toHaveTextContent(
        /^(Darkened|Lightened) to #[0-9a-f]{6} so text on it stays readable$/i
      );
    });

    it('carries the harmony into the seed', () => {
      const { onGenerate } = renderForm({ moreOpen: true });
      choose('theme-accent', 'complementary');
      generate();
      expect(lastSeed(onGenerate)).toMatchObject({ harmony: 'complementary', accent: '' });
    });

    it('opens a custom accent on the colour Auto was showing', () => {
      const { onGenerate } = renderForm({ moreOpen: true });
      choose('theme-accent', 'custom');
      const accent = screen.getByLabelText('Accent') as HTMLInputElement;
      expect(accent.value).toMatch(/^#[0-9a-f]{6}$/i);

      generate();
      expect(lastSeed(onGenerate).accent).toBe(accent.value);
    });

    it('opens a custom background on the colour Auto was showing', () => {
      renderForm({ moreOpen: true });
      choose('theme-surfaces', 'custom');
      expect(screen.getByLabelText('Background')).toHaveValue(
        resolveSeedSurface(DEFAULT_SEED).background
      );
    });

    /*
     * The Base group and the editor's light or dark follow the colour: a light background picked
     * under Dark makes a light theme, and the group has to say so.
     */
    /*
     * The Base control follows the colour, read off the fitted ground at render. The handler stores
     * only the colour: fitting inside the input event made a picker drag over mid greys lag. The
     * seed's own `base` is not read while a background is picked, so it keeps the base the user
     * chose, and that is where Auto returns to.
     */
    it('moves the Base control to the base a hand-picked background belongs to', () => {
      const { onGenerate, onFormChange } = renderForm({ moreOpen: true, background: '#101820' });
      fireEvent.change(screen.getByLabelText('Background'), { target: { value: '#fdf6e3' } });

      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
      expect(onFormChange).toHaveBeenLastCalledWith(
        expect.objectContaining({ background: '#fdf6e3', base: null })
      );
      generate();
      expect(lastSeed(onGenerate)).toMatchObject({ background: '#fdf6e3' });
    });

    /*
     * The Base control reads the ground the theme really gets, and that ground keeps its side. Set
     * once when the colour is typed, it would describe a stale theme after a High contrast click
     * that moves the ground.
     */
    it('shows the base of the fitted ground, through a High contrast change', () => {
      renderForm({ moreOpen: true, base: 'dark', background: '#777777' });
      // `#777777` sits just on the light side, and a stale 'dark' in the form state cannot win.
      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
      fireEvent.click(box('theme-high-contrast'));
      expect(screen.getByRole('radio', { name: 'Light' })).toBeChecked();
    });

    it('goes back to an auto background when a temperature is chosen', () => {
      const { onGenerate } = renderForm({ moreOpen: true, background: '#101820' });
      choose('theme-surfaces', 'cool');
      generate();
      expect(lastSeed(onGenerate)).toMatchObject({ temperature: 'cool', background: '' });
      expect(screen.queryByLabelText('Background')).toBeNull();
    });

    it('opens custom text on the solved colour, and says when a pick was lightened', () => {
      renderForm({ moreOpen: true });
      choose('theme-text', 'custom');
      expect(screen.getByLabelText('Text')).toHaveValue(
        resolveSeedSurface(DEFAULT_SEED).foreground
      );
      expect(screen.getByTestId('theme-text-note')).toHaveTextContent(
        'The main text uses this colour'
      );

      // Dark grey text on a dark ground is unreadable, so the palette lifts it and says where to.
      fireEvent.change(screen.getByLabelText('Text'), { target: { value: '#303030' } });
      expect(screen.getByTestId('theme-text-note')).toHaveTextContent(
        /Lightened to #[0-9a-f]{6} so it stays readable as text/i
      );
    });
  });

  /*
   * The line is always there, one line tall. If it appeared only when the brand had moved,
   * Surprise me would push the whole form down and back on every other click.
   */
  describe('the brand line', () => {
    it('says what the brand is for while it is used as picked', () => {
      renderForm();
      const line = screen.getByTestId('theme-brand-note');
      expect(line).toHaveTextContent('Buttons, links and highlights use this colour');
      expect(line).toHaveAttribute('data-moved', 'false');
    });

    it('says the brand was lightened, and to what, on a dark ground', () => {
      renderForm();
      // A navy brand on a dark ground cannot be read as text, so it is lifted.
      fireEvent.change(screen.getByLabelText('Brand'), { target: { value: '#1e3a8a' } });
      const line = screen.getByTestId('theme-brand-note');
      expect(line).toHaveAttribute('data-moved', 'true');
      expect(line).toHaveTextContent(/^Lightened to #[0-9a-f]{6} so it stays readable as text$/i);
    });

    it('says the brand was darkened on a light ground', () => {
      renderForm({ base: 'light', brand: '#f5c518' });
      expect(screen.getByTestId('theme-brand-note')).toHaveTextContent(/^Darkened to #/);
    });

    it('stays one line with the full sentence behind it, whatever the brand does', () => {
      renderForm({ base: 'light' });
      for (const brand of ['#2cba7a', '#f5c518', '#1e3a8a']) {
        fireEvent.change(screen.getByLabelText('Brand'), { target: { value: brand } });
        const line = screen.getByTestId('theme-brand-note');
        expect(line.className.split(/\s+/)).toContain('h-4');
        expect(line.querySelector('.truncate')).toHaveAttribute('title');
      }
    });
  });

  // The live preview. What it PAINTS is the controller's half; what this file owns is when the
  // form asks for a paint and when it asks for the take-down.

  it('asks for a paint while Live preview is checked, and on every change', () => {
    const { onPreview } = renderForm();
    expect(onPreview).toHaveBeenLastCalledWith(DEFAULT_SEED);

    fireEvent.change(screen.getByLabelText('Brand'), { target: { value: '#ff0000' } });
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ brand: '#ff0000' }));
  });

  it('takes the preview down when the box is unchecked, and asks again when it is checked', () => {
    const { onPreview } = renderForm();
    expect(box('theme-live-preview')).toBeChecked();

    fireEvent.click(box('theme-live-preview'));
    expect(box('theme-live-preview')).not.toBeChecked();
    expect(onPreview).toHaveBeenLastCalledWith(null);

    fireEvent.click(box('theme-live-preview'));
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({ brand: '#2cba7a' }));
  });

  it('takes the preview down when it leaves the screen', () => {
    const { onPreview, unmount } = renderForm();
    expect(onPreview).toHaveBeenLastCalledWith(expect.objectContaining({}));
    unmount();
    // Collapsing the form and the panel dropping below its width floor both unmount it, so the
    // take-down on unmount is what ends the paint there.
    expect(onPreview).toHaveBeenLastCalledWith(null);
  });

  it('reads the checkbox from the form it is handed', () => {
    const { onPreview } = renderForm({ brand: '#0000ff', base: 'light', livePreview: false });
    expect(onPreview).toHaveBeenLastCalledWith(null);

    fireEvent.click(box('theme-live-preview'));
    expect(onPreview).toHaveBeenLastCalledWith({
      ...DEFAULT_SEED,
      brand: '#0000ff',
      base: 'light'
    });
  });
});
