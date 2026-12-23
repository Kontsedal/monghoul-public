/**
 * New theme form: a brand colour and a few choices, turned into a whole theme (`chooseBase.tsx`
 * keeps the library). The brand is the only colour up front, with swatches and Surprise me; then
 * the choices a person can judge by eye (base, style tiles, high contrast). Background, text and
 * accent fold behind More options, on Auto until picked.
 *
 * Live preview paints the seed on the whole app. The form hands the controller a seed and the
 * controller builds and paints, because a paint re-renders the library around this form, and
 * anything derived here from `currentTheme` would repaint on its own paint.
 */

import type { GenerateFormState } from '@renderer/features/themeEditor/themeEditorPanel.types';
import { Button } from '@renderer/primitives/form/button';
import { Checkbox } from '@renderer/primitives/form/checkbox';
import { SegmentedGroup } from '@renderer/primitives/form/segmentedGroup';
import { Select } from '@renderer/primitives/form/select';
import { Disclosure } from '@renderer/primitives/layout/disclosure';
import { contrastRatio, relativeLuminance } from '@renderer/theme/colors';
import {
  BRAND_SWATCHES,
  deriveSeedTheme,
  nearestBase,
  surpriseSeed,
  type ThemeSeed
} from '@renderer/theme/generate';
import { HARMONY_OPTIONS, STYLE_OPTIONS, TEMPERATURE_OPTIONS } from '@renderer/theme/styles';
import type { ThemeBase, ThemeHarmony, ThemeTemperature } from '@renderer/theme/types';
import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import {
  MdAutoFixHigh,
  MdBrightness1,
  MdBrightnessMedium,
  MdCasino,
  MdDarkMode,
  MdInfoOutline,
  MdLightMode
} from 'react-icons/md';
import { ColorInput, type RecentColorProps } from './colorInput';
import { StylePicker } from './stylePicker';

interface NewThemeFormProps extends RecentColorProps {
  /**
   * The form's state, owned by the controller: entering the refine step unmounts this form, and
   * Back has to find it as it was left.
   */
  form: GenerateFormState;
  onFormChange: (state: GenerateFormState) => void;
  /**
   * Takes the SEED, not a theme. The controller builds it (`buildThemeFromSeed`), mints the id
   * and opens the refine step, so the Generate button and the live preview cannot produce two
   * different themes from one seed.
   */
  onGenerate: (seed: ThemeSeed) => void;
  /**
   * The live preview: a seed paints it on the app, `null` puts the active theme back. Must be a
   * STABLE reference — an effect here calls it.
   */
  onPreview: (seed: ThemeSeed | null) => void;
}

/**
 * The labels drop below 300px of form width and the icons stay, so four segments hold down to
 * the drawer's floor. The form root is the `@container`; the same rule Slow Queries uses.
 */
const LABEL_AT_300 = '@max-[300px]:hidden';

const BASE_OPTIONS = [
  { key: 'light', label: 'Light', icon: MdLightMode, labelClass: LABEL_AT_300 },
  { key: 'dim', label: 'Dim', icon: MdBrightnessMedium, labelClass: LABEL_AT_300 },
  { key: 'dark', label: 'Dark', icon: MdDarkMode, labelClass: LABEL_AT_300 },
  { key: 'black', label: 'Black', icon: MdBrightness1, labelClass: LABEL_AT_300 }
] as const;

/** A Select value that means "the field below holds a hand-picked colour". */
const CUSTOM = 'custom';
const CUSTOM_OPTION = { value: CUSTOM, label: 'Custom colour', description: 'Pick it yourself' };

const ACCENT_OPTIONS = [...HARMONY_OPTIONS, CUSTOM_OPTION];
const SURFACE_OPTIONS = [...TEMPERATURE_OPTIONS, CUSTOM_OPTION];
const TEXT_OPTIONS = [
  { value: 'auto', label: 'Auto', description: 'Solved for contrast against the background' },
  CUSTOM_OPTION
];

const labelOf = (options: ReadonlyArray<{ value: string; label: string }>, value: string) =>
  options.find((option) => option.value === value)?.label ?? value;

const same = (a: unknown, b: string) =>
  typeof a === 'string' && a.toLowerCase() === b.toLowerCase();

function FieldLabel({ children }: { children: string }): React.JSX.Element {
  return (
    <div className="text-10 font-medium mb-1" style={{ color: 'var(--color-foreground-tertiary)' }}>
      {children}
    </div>
  );
}

/**
 * The theme the form's colours made, and the seed it was made from. The fit notes read both from
 * this ONE snapshot: mixing the urgent form values with the deferred theme would flash "Too close to
 * the background to read" for a frame when High contrast is switched on, because the 7:1 floor
 * arrives before the theme fits to it.
 */
interface FittedTheme {
  seed: Omit<ThemeSeed, 'style'>;
  theme: ReturnType<typeof deriveSeedTheme>;
}

/** Whether a colour misses the text floor on the two main surfaces of the theme it made. */
function missesFloor({ seed, theme }: FittedTheme, color: unknown): boolean {
  const floor = seed.highContrast ? 7 : 4.5;
  const c = theme.colors;
  if (typeof color !== 'string' || !c) return false;
  return [c.background, c.backgroundSecondary].some(
    (ground) => typeof ground === 'string' && contrastRatio(color, ground) < floor - 0.01
  );
}

/**
 * One line under a picked colour: what the colour is for, or how the palette changed it.
 *
 * It is ALWAYS one line and always there while its field is, so Surprise me does not push the
 * whole form down and back. It names the change (darkened or lightened), the colour it produced,
 * and what it is for. A narrow panel truncates it, and the full sentence is its tooltip.
 */
function FitLine({
  picked,
  shown,
  idle,
  reason = 'so it stays readable as text',
  short = false,
  testId
}: {
  picked: string;
  shown: unknown;
  /** What the line says while the colour is used exactly as picked. */
  idle: string;
  /** Why the colour moved, after "Darkened to #…". */
  reason?: string;
  /**
   * The colour still misses its floor after the fit. The solvers are built so this cannot happen
   * (a ground without room is moved first), and the line says so plainly if it ever does rather
   * than claiming the colour "stays readable".
   */
  short?: boolean;
  testId: string;
}): React.JSX.Element {
  // No picked colour yet (the deferred snapshot a frame behind a "Custom colour" choice) is not a
  // move, so it reads as the plain line rather than a "Lightened to…" flash.
  const moved = picked && typeof shown === 'string' && !same(shown, picked) ? shown : null;
  const verb =
    moved && relativeLuminance(moved) < relativeLuminance(picked) ? 'Darkened' : 'Lightened';
  const state = short ? 'short' : moved ? 'moved' : 'as-picked';
  const sentence = short
    ? 'Too close to the background to read. Pick a darker or lighter colour'
    : moved
      ? `${verb} to ${moved} ${reason}`
      : idle;
  return (
    <p
      data-testid={testId}
      data-moved={moved ? 'true' : 'false'}
      data-state={state}
      className="flex items-center gap-1 h-4 text-10"
      style={{ color: short ? 'var(--color-warning)' : 'var(--color-foreground-tertiary)' }}
    >
      <MdInfoOutline size={12} className="shrink-0" aria-hidden="true" />
      <span className="truncate" title={sentence}>
        {moved && !short ? (
          <>
            {verb} to{' '}
            <span
              aria-hidden="true"
              className="inline-block w-2.5 h-2.5 rounded-sm align-[-1px]"
              style={{ backgroundColor: moved }}
            />{' '}
            <span className="font-mono">{moved}</span> {reason}
          </>
        ) : (
          sentence
        )}
      </span>
    </p>
  );
}

/**
 * What More options holds, in the fewest words: the choices that are not on Auto.
 *
 * A custom row names only the thing that is custom, and the three share one word, so a 380px
 * drawer does not cut the summary off before the third row is named.
 */
function optionsSummary(form: GenerateFormState): string {
  const customs = [
    form.accent && 'accent',
    form.background && 'background',
    form.foreground && 'text'
  ].filter(Boolean);
  const parts: string[] = [];
  if (!form.accent && form.harmony !== 'auto') {
    parts.push(`${labelOf(HARMONY_OPTIONS, form.harmony)} accent`);
  }
  if (!form.background && form.temperature !== 'brand') {
    parts.push(`${labelOf(TEMPERATURE_OPTIONS, form.temperature)} surfaces`);
  }
  if (customs.length > 0) parts.push(`Custom ${customs.join(', ')}`);
  return parts.length > 0 ? parts.join(' · ') : 'All on Auto';
}

/** What the form's parts read and change. */
interface FormPartProps {
  form: GenerateFormState;
  setForm: (patch: Partial<GenerateFormState>) => void;
  recent: RecentColorProps;
  fitted: FittedTheme;
}

/** Brand: the one colour asked for up front, with swatches and Surprise me. */
function BrandField({
  form,
  setForm,
  recent,
  fitted,
  onSurprise
}: FormPartProps & { onSurprise: () => void }): React.JSX.Element {
  const primary = fitted.theme.colors.primary;
  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-2">
        <div className="flex-1 min-w-0">
          <ColorInput
            {...recent}
            label="Brand"
            value={form.brand}
            onChange={(v) => setForm({ brand: v })}
          />
        </div>
        <Button
          variant="ghost"
          size="sm"
          data-testid="theme-surprise"
          onClick={onSurprise}
          title="A random brand, style, accent and surface"
          aria-label="Surprise me"
        >
          <MdCasino size={13} />
          <span className={LABEL_AT_300}>Surprise me</span>
        </Button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {BRAND_SWATCHES.map((hex) => {
          const chosen = same(form.brand, hex);
          return (
            <button
              key={hex}
              type="button"
              data-testid={`theme-swatch-${hex.slice(1)}`}
              onClick={() => setForm({ brand: hex })}
              title={hex}
              aria-label={`Brand ${hex}`}
              aria-pressed={chosen}
              className="w-4 h-4 rounded-full transition-transform hover:scale-110"
              style={{
                backgroundColor: hex,
                boxShadow: chosen
                  ? '0 0 0 2px var(--color-background-secondary), 0 0 0 3px var(--color-foreground)'
                  : 'inset 0 0 0 1px rgba(128,128,128,0.25)'
              }}
            />
          );
        })}
      </div>
      <FitLine
        picked={fitted.seed.brand}
        shown={primary}
        short={missesFloor(fitted, primary)}
        idle="Buttons, links and highlights use this colour"
        testId="theme-brand-note"
      />
    </div>
  );
}

/** Accent, Surfaces and Text, each on Auto until the user picks a colour of their own. */
function MoreOptions({ form, setForm, recent, fitted }: FormPartProps): React.JSX.Element {
  const { seed: noted, theme: current } = fitted;
  const autoAccent = typeof current.colors.accent === 'string' ? current.colors.accent : form.brand;

  const accentValue = form.accent ? CUSTOM : form.harmony;
  const surfaceValue = form.background ? CUSTOM : form.temperature;
  const textValue = form.foreground ? CUSTOM : 'auto';
  const summary = optionsSummary(form);
  return (
    <Disclosure
      summary={
        <span className="min-w-0 flex items-baseline gap-2">
          <span className="shrink-0">More options</span>
          <span
            className="truncate text-10"
            title={summary}
            style={{ color: 'var(--color-foreground-tertiary)' }}
          >
            {summary}
          </span>
        </span>
      }
      open={form.moreOpen}
      onOpenChange={(moreOpen) => setForm({ moreOpen })}
      data-testid="theme-more-options"
    >
      <div>
        <FieldLabel>Accent</FieldLabel>
        <Select
          options={ACCENT_OPTIONS}
          value={accentValue}
          onChange={(v) =>
            setForm(
              v === CUSTOM ? { accent: autoAccent } : { harmony: v as ThemeHarmony, accent: '' }
            )
          }
          selectSize="sm"
          aria-label="Accent colour"
          data-testid="theme-accent"
        />
        {form.accent && (
          <div className="mt-1.5 space-y-1">
            <ColorInput
              {...recent}
              label="Accent"
              value={form.accent}
              onChange={(v) => setForm({ accent: v })}
            />
            <FitLine
              picked={noted.accent}
              shown={current.colors.accent}
              short={missesFloor(fitted, current.colors.accent)}
              idle="Badges, alert titles and highlights use this colour"
              testId="theme-accent-note"
            />
          </div>
        )}
      </div>

      <div>
        <FieldLabel>Surfaces</FieldLabel>
        <Select
          options={SURFACE_OPTIONS}
          value={surfaceValue}
          onChange={(v) =>
            setForm(
              v === CUSTOM
                ? { background: current.palette.background }
                : { temperature: v as ThemeTemperature, background: '' }
            )
          }
          selectSize="sm"
          aria-label="Surfaces"
          data-testid="theme-surfaces"
        />
        {form.background && (
          <div className="mt-1.5 space-y-1">
            {/* The handler only stores the colour. The Base control reads the base off the
                FITTED ground at render (`shownBase`), so it always agrees with the colour, and no
                fit runs inside the input event: a drag over mid greys would fit on every event
                before the field could update. */}
            <ColorInput
              {...recent}
              label="Background"
              value={form.background}
              onChange={(v) => setForm({ background: v })}
            />
            <FitLine
              picked={noted.background}
              shown={current.palette.background}
              idle="Every surface in the theme is shaded from this colour"
              reason="so text on it stays readable"
              testId="theme-background-note"
            />
          </div>
        )}
      </div>

      <div>
        <FieldLabel>Text</FieldLabel>
        <Select
          options={TEXT_OPTIONS}
          value={textValue}
          onChange={(v) => setForm({ foreground: v === CUSTOM ? current.palette.foreground : '' })}
          selectSize="sm"
          aria-label="Text colour"
          data-testid="theme-text"
        />
        {form.foreground && (
          <div className="mt-1.5 space-y-1">
            <ColorInput
              {...recent}
              label="Text"
              value={form.foreground}
              onChange={(v) => setForm({ foreground: v })}
            />
            <FitLine
              picked={noted.foreground}
              shown={current.palette.foreground}
              short={missesFloor(fitted, current.palette.foreground)}
              idle="The main text uses this colour"
              testId="theme-text-note"
            />
          </div>
        )}
      </div>
    </Disclosure>
  );
}

export function NewThemeForm({
  form,
  onFormChange,
  onGenerate,
  onPreview,
  recentColors,
  onColorUsed
}: NewThemeFormProps): React.JSX.Element {
  /** The OS preference, read once — what the base means until the user chooses one. */
  const [prefersDark] = useState(() => window.matchMedia('(prefers-color-scheme: dark)').matches);
  const setForm = (patch: Partial<GenerateFormState>) => onFormChange({ ...form, ...patch });

  const base: ThemeBase = form.base ?? (prefersDark ? 'dark' : 'light');

  /**
   * The seed without its style, which is what the five style tiles share. Memoised on plain
   * values, like the seed below.
   */
  const tone = useMemo<Omit<ThemeSeed, 'style'>>(
    () => ({
      brand: form.brand,
      base,
      harmony: form.harmony,
      temperature: form.temperature,
      highContrast: form.highContrast,
      background: form.background,
      foreground: form.foreground,
      accent: form.accent
    }),
    [
      form.brand,
      base,
      form.harmony,
      form.temperature,
      form.highContrast,
      form.background,
      form.foreground,
      form.accent
    ]
  );

  /**
   * The whole seed, memoised because it is also the preview effect's dependency. A seed rebuilt
   * on every render would fire that effect on every render, and the paint it fires re-renders
   * this component: the two would chase each other.
   */
  const seed = useMemo<ThemeSeed>(() => ({ ...tone, style: form.style }), [tone, form.style]);

  /** The seed to paint: none while Live preview is off. This form is mounted only while open. */
  const previewSeed = form.livePreview ? seed : null;
  useEffect(() => {
    onPreview(previewSeed);
  }, [previewSeed, onPreview]);

  /**
   * Take the preview down when this form leaves the screen: the New theme button collapsing it,
   * or the panel dropping below its width floor. Generate and Customize take the paint over
   * first, so the controller ignores this call for them.
   *
   * A mount-only effect through a ref, rather than a cleanup on the effect above. A cleanup
   * there runs between two seeds, so every keystroke would flash the active theme.
   */
  const previewRef = useRef(onPreview);
  useEffect(() => {
    previewRef.current = onPreview;
  }, [onPreview]);
  useEffect(() => () => previewRef.current(null), []);

  /**
   * One exact theme per style for the tiles; the chosen one is `current`. Each tile fits its own
   * ground, or it would lie: under Balanced a custom `#555555` fits to `#444444`, while choosing
   * Soft gives `#545454`. Five exact tiles cost about 38 ms. They are keyed on the deferred seed
   * without its style, so a colour-picker drag paints the app first and the tiles after; the Base
   * control and the "Custom colour" prefills read this derived theme.
   */
  const deferredTone = useDeferredValue(tone);
  const tileThemes = useMemo(
    () => STYLE_OPTIONS.map((option) => deriveSeedTheme({ ...deferredTone, style: option.value })),
    [deferredTone]
  );
  const current =
    tileThemes[STYLE_OPTIONS.findIndex((option) => option.value === form.style)] ??
    (tileThemes[0] as (typeof tileThemes)[number]);

  /* The base the Base control shows. Under a hand-picked background it is read off the ground the
     theme really gets, which `fitGround` may have moved, so a style or High contrast change that
     moves the ground moves the control with it. */
  const shownBase: ThemeBase = form.background ? nearestBase(current.palette.background) : base;
  const parts: FormPartProps = {
    form,
    setForm,
    recent: { recentColors, onColorUsed },
    fitted: { seed: deferredTone, theme: current }
  };

  const surprise = () => {
    const next = surpriseSeed(seed);
    setForm({
      brand: next.brand,
      style: next.style,
      harmony: next.harmony,
      temperature: next.temperature,
      background: '',
      foreground: '',
      accent: ''
    });
  };

  return (
    <div
      data-testid="theme-new-form"
      className="@container rounded-lg border p-3 space-y-3"
      style={{
        borderColor: 'var(--color-border)',
        backgroundColor: 'var(--color-background-secondary)'
      }}
    >
      <BrandField {...parts} onSurprise={surprise} />

      {/*
        The base. A different base drops a hand-picked background and text: those belong to the
        base they were picked under, and re-deriving is what the choice means. The checked base
        cannot be clicked again (a radio fires on a change only), so the way back to an auto
        background is the Surfaces select.
      */}
      <div>
        <FieldLabel>Base</FieldLabel>
        <SegmentedGroup
          options={BASE_OPTIONS}
          value={shownBase}
          onChange={(next) => setForm({ base: next, background: '', foreground: '' })}
          size="sm"
          fill
          ariaLabel="Theme base"
          testIdPrefix="theme-base"
        />
      </div>

      <div>
        <FieldLabel>Style</FieldLabel>
        <StylePicker
          value={form.style}
          onChange={(style) => setForm({ style })}
          themes={tileThemes}
        />
      </div>

      <MoreOptions {...parts} />

      <Checkbox
        size="sm"
        checked={form.highContrast}
        onChange={(highContrast) => setForm({ highContrast })}
        label="High contrast"
        description="Text and syntax colours reach 7:1 on the main surfaces"
        data-testid="theme-high-contrast"
      />

      {/*
        The app behind the drawer wears the seed while the user picks, so a theme can be judged on
        the app rather than on swatches. Checked by default, because a form that answers "what does
        this look like" only after a commit answers it too late. Nothing is written while it
        paints, and unchecking it, closing the form or closing the drawer puts the active theme
        straight back.
      */}
      <Checkbox
        size="sm"
        checked={form.livePreview}
        onChange={(livePreview) => setForm({ livePreview })}
        label="Live preview"
        description="Paint the app with this theme while you pick"
        data-testid="theme-live-preview"
      />

      <Button
        variant="primary"
        size="sm"
        className="w-full"
        data-testid="theme-generate"
        onClick={() => onGenerate(seed)}
      >
        <MdAutoFixHigh size={14} />
        Generate Theme
      </Button>
    </div>
  );
}
