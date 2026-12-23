/**
 * Every built-in theme is measured against WCAG AA here, so "the themes are readable" is a gate
 * rather than an opinion.
 *
 * A colour token is a string until something composites it against a surface, so no other test
 * sees these numbers. Typical failures are a text tier such as `foregroundTertiary` (the tier that
 * carries most of the app's small labels) below 4.5:1, `warning` and `success` unreadable on a
 * light theme, and chart series below 3:1.
 *
 * ## The thresholds, and why each token sits where it does
 *
 * `contrastRatio`'s docblock has the WCAG numbers. What is a judgement call is *which surfaces
 * each token has to survive*, and that is driven by where the app actually paints it:
 *
 * - **Text tiers** (`foreground`, `foregroundSecondary`, `foregroundTertiary`) → 4.5:1 on all
 *   three surfaces. All three surfaces really do carry small text: `background` is the tree and
 *   the results, `backgroundSecondary` is forms and cards, `backgroundTertiary` is the footer,
 *   menus and popovers.
 * - **Status + brand** (`error`, `warning`, `success`, `info`, `primary`, `secondary`, `accent`)
 *   → 4.5:1 on all three surfaces and on `hover`. Each one is text somewhere: `AlertBox` renders
 *   its title in the accent colour on `backgroundSecondary`, and a menu's danger row is
 *   `text-error` on `backgroundTertiary`, on `hover` while it has the focus
 *   (`components/menu/menuItemStyles.tsx`). The tertiary surface had the 3:1 icon floor until
 *   2026-12-20, and five themes put the danger row under 4.5:1 there.
 * - **`actionText` on `action`** → 4.5:1. A button label on its own fill; nothing else is behind
 *   it.
 * - **Chart series** → 3:1 against both content surfaces, AND distinct from each other.
 *   Distinctness is its own assertion because it is the constraint a naive contrast fix breaks:
 *   pushing three similar greys to the floor collapses them onto one value, which passes contrast
 *   and destroys the chart.
 *
 * ## What is deliberately NOT asserted
 *
 * `border` is 1.13–2.60 against its surfaces in every theme and that is left alone. 1.4.11 covers
 * a boundary only when the boundary is the sole means of identifying a control; these are mostly
 * dividers and card edges, where a low-contrast hairline is the intent. The exception, a text
 * input whose unfocused border is its only affordance, is a component question, not a token one.
 */

import { dropdownOptionRow } from '@renderer/components/dropdown';
import { menuItemClasses } from '@renderer/components/menu/menuItemStyles';
import { BADGE_VARIANT_FG } from '@renderer/primitives/display/badge';
import { selectOptionDetail, selectOptionRow } from '@renderer/primitives/form/select';
import { compositeOver } from '@renderer/theme/colorMath';
import {
  CONTROL_BORDER_TARGET_DARK,
  colorToRgba,
  contrastRatio,
  controlBorderColor,
  isDarkColor,
  rgbaToHex
} from '@renderer/theme/colors';
import { DEFAULT_THEME_VALUES, getBuiltInThemes } from '@renderer/theme/defaults';
import { buildThemeFromSeed } from '@renderer/theme/generate';
import { derivePaletteColors } from '@renderer/theme/palette';
import type { ThemeColors } from '@renderer/theme/types';
import { readRendererSource } from '@tests/helpers/client/sourceText';
import { describe, expect, it } from 'vitest';

const TEXT_MIN = 4.5;
const NON_TEXT_MIN = 3;

const ALL_SURFACES = ['background', 'backgroundSecondary', 'backgroundTertiary'] as const;
/** The two content surfaces, which the derived-palette and type-label cases measure. */
const TEXT_SURFACES = ['background', 'backgroundSecondary'] as const;

/** `default` is the fallback a failed theme load lands on, so it is measured too. */
const THEMES: Array<{ id: string; colors: ThemeColors }> = [
  { id: 'default (fallback)', colors: DEFAULT_THEME_VALUES.colors as ThemeColors },
  ...getBuiltInThemes().map((t) => ({ id: t.id, colors: t.colors as ThemeColors }))
];

type Token = keyof ThemeColors;

const TEXT_TIERS: Token[] = ['foreground', 'foregroundSecondary', 'foregroundTertiary'];
const STATUS_AND_BRAND: Token[] = [
  'error',
  'warning',
  'success',
  'info',
  'primary',
  'secondary',
  // The brand highlight for badges and chips. It ships equal to each theme's `secondary`
  // but is independently settable, so it is measured rather than assumed.
  'accent'
];

/**
 * A token's literal colour.
 *
 * `ColorValue` is `string | { ref, opacity?, brightness?, saturation? }` — the second form is
 * a *reference* to another token with modifiers, which cannot be measured without resolving
 * it first. Every built-in theme writes literals (asserted below), so hitting the object form
 * here means a built-in started using a ref and this file would be measuring the wrong thing.
 */
function literal(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error(`expected a literal colour, got ${JSON.stringify(value)}`);
  }
  return value;
}

/** `4.53` — kept short so a failure message stays readable. */
const at = (fg: unknown, bg: unknown) =>
  Math.round(contrastRatio(literal(fg), literal(bg)) * 100) / 100;

describe.each(THEMES)('$id', ({ colors }) => {
  it.each(TEXT_TIERS)('%s is legible on every surface', (token) => {
    for (const surface of ALL_SURFACES) {
      expect({ token, surface, ratio: at(colors[token], colors[surface]) }).toEqual({
        token,
        surface,
        ratio: expect.any(Number)
      });
      expect(at(colors[token], colors[surface])).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });

  it.each(STATUS_AND_BRAND)('%s is legible as text on every surface and on hover', (token) => {
    for (const surface of ALL_SURFACES) {
      expect(at(colors[token], colors[surface]), `${token} on ${surface}`).toBeGreaterThanOrEqual(
        TEXT_MIN
      );
    }
    // `hover` is drawn over the tertiary surface in a menu, so it is measured as that blend.
    const hover = literal(colors.hover);
    const blend = compositeOver(
      hover,
      colorToRgba(hover)?.a ?? 1,
      literal(colors.backgroundTertiary)
    );
    expect(at(colors[token], blend), `${token} on hover`).toBeGreaterThanOrEqual(TEXT_MIN);
  });

  it('renders a button label legibly on its own fill', () => {
    expect(at(colors.actionText, colors.action)).toBeGreaterThanOrEqual(TEXT_MIN);
  });

  /**
   * The selected chip: `bg-selection text-foreground`, the pair the segmented control, the menus
   * and the colour picker's selected row use. `selection` is the brand at a low alpha, so it is
   * measured as the blend it makes over each surface. The old picker row painted `text-primary`
   * here, which sits under 4.5:1 in five themes.
   */
  it('reads the foreground on a selected row over every surface', () => {
    const selection = literal(colors.selection);
    const alpha = colorToRgba(selection)?.a ?? 1;
    for (const surface of ALL_SURFACES) {
      const blend = compositeOver(selection, alpha, literal(colors[surface]));
      expect({ surface, ratio: at(colors.foreground, blend) }).toEqual({
        surface,
        ratio: expect.any(Number)
      });
      expect(at(colors.foreground, blend)).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });

  it('gives every chart series contrast against both content surfaces', () => {
    const series = (colors.chartColors ?? []).map(literal);
    expect(series.length).toBeGreaterThan(0);
    for (const [i, hex] of series.entries()) {
      for (const surface of TEXT_SURFACES) {
        expect({ i, hex, surface, ratio: at(hex, colors[surface]) }).toMatchObject({
          ratio: expect.any(Number)
        });
        expect(at(hex, colors[surface])).toBeGreaterThanOrEqual(NON_TEXT_MIN);
      }
    }
  });

  /**
   * The constraint a contrast-only fix breaks. Paper and Ink are monochrome ramps, so
   * pushing an out-of-spec grey to the floor lands it on top of a sibling — passing this
   * file's other assertion while making two series indistinguishable in the chart.
   */
  it('keeps every chart series distinct from the others', () => {
    const series = (colors.chartColors ?? []).map((c) => literal(c).toLowerCase());
    expect(new Set(series).size).toBe(series.length);
  });
});

describe('the audit itself', () => {
  /**
   * A guard on the guard. `describe.each` over an empty array silently passes, and so does
   * a `ThemeColors` that stopped carrying the keys above — either would make this whole file
   * vacuous while staying green (`.wiki/pitfalls/tests-that-cannot-fail.md`).
   */
  it('measured every built-in theme, plus the fallback', () => {
    expect(THEMES.length).toBe(getBuiltInThemes().length + 1);
    expect(THEMES.length).toBeGreaterThanOrEqual(13);
    for (const { colors } of THEMES) {
      // Also the guard that `literal()` above can rely on: a built-in that switched to a
      // `{ ref }` modifier would make every ratio in this file measure a resolved value the
      // test never resolved.
      for (const token of [...TEXT_TIERS, ...STATUS_AND_BRAND, 'action', 'actionText'] as Token[]) {
        expect(typeof colors[token]).toBe('string');
      }
    }
  });

  it('computes a ratio it could actually fail on', () => {
    // Sanity-check the measuring instrument, not the themes: the extremes and a known middle.
    expect(at('#000000', '#ffffff')).toBe(21);
    expect(at('#ffffff', '#ffffff')).toBe(1);
    // The value that started the audit — the old `foregroundTertiary` on Monghoul Dark.
    expect(at('#5c6370', '#18181c')).toBeLessThan(TEXT_MIN);
  });
});
/**
 * A control's boundary has a floor AND a ceiling, and the ceiling is the point.
 *
 * The floor is 1.4.11: 3:1 when the border is the only thing identifying the control, which an
 * unfocused input's is. The ceiling exists because the first fix for the floor was one CSS ratio
 * for every theme — tuned to the worst light theme, which left the dark ones at 4.36-4.94:1 and
 * the two monochromes at 6.53 and 8.33. A near-white hairline around every input passes contrast
 * and looks wrong, and nothing measured it, so it stood.
 */
describe('control borders are a boundary, not a highlight', () => {
  /* `THEMES` and `at` are the file's own, so this measures the same values every other case
     here does — including the fallback theme, which ships when nothing is applied. */
  const solved = (colors: ThemeColors) =>
    controlBorderColor(
      String(colors.border),
      String(colors.foreground),
      String(colors.backgroundSecondary)
    );

  /**
   * A light theme keeps 1.4.11's 3:1. A dark theme takes a softer target, because a light line on a
   * dark ground glows: see `CONTROL_BORDER_TARGET_DARK`.
   */
  it('clears the boundary floor of its kind in every theme', () => {
    let dark = 0;
    for (const { id, colors } of THEMES) {
      const isDark = isDarkColor(String(colors.backgroundSecondary));
      if (isDark) dark++;
      expect(
        at(solved(colors), colors.backgroundSecondary),
        `${id}: control border on its own fill`
      ).toBeGreaterThanOrEqual(isDark ? CONTROL_BORDER_TARGET_DARK : 3);
    }
    // Both kinds are measured: a list of one kind would leave the other rule untested.
    expect(dark).toBeGreaterThan(0);
    expect(dark).toBeLessThan(THEMES.length);
  });

  it('keeps a dark theme under 3:1, so the softer target is the one in use', () => {
    for (const { id, colors } of THEMES) {
      if (!isDarkColor(String(colors.backgroundSecondary))) continue;
      // A theme whose own border is stronger than the target keeps its border.
      if (at(colors.border, colors.backgroundSecondary) >= CONTROL_BORDER_TARGET_DARK) continue;
      expect(at(solved(colors), colors.backgroundSecondary), id).toBeLessThan(3);
    }
  });

  /**
   * 4.5 is deliberately the text floor: a boundary that has climbed into text territory is
   * shouting. Every built-in lands 3.52-3.68 with the solved weight; the old constant put six
   * themes over this line.
   */
  it('never climbs into text-contrast territory', () => {
    for (const { id, colors } of THEMES) {
      expect(
        at(solved(colors), colors.backgroundSecondary),
        `${id}: control border on its own fill`
      ).toBeLessThan(4.5);
    }
  });

  it('leaves a border that already reads as a boundary alone', () => {
    // A theme whose own border is strong enough needs no blend at all.
    const strong = controlBorderColor('#888888', '#ffffff', '#1a1a1a');
    expect(strong).toBe('#888888');
  });
});

/**
 * The edit-row focus ring, which was unusable at the job its name describes.
 *
 * `sections.resultViewer.editingInputFocus` is generated for every theme and was written by hand
 * in all eleven built-ins, and it was read by NOTHING. It could not be: the derivation was
 * `shiftLightness(brand, dark ? -20 : 15)`, which moves the brand TOWARD the surface it is drawn
 * on, and it measured 2.82:1 in Monghoul Dark and 2.79:1 in Midnight Ocean against the field it
 * outlines. WCAG 1.4.11 asks 3:1 of a focus indicator, so the fields took `--color-primary`
 * instead and the token sat in the schema for a year describing a colour nobody could use.
 *
 * Both surfaces are measured, because the ring is the field's border: the field fill is inside it
 * and the editing overlay is outside it, and 1.4.11 is about the colours adjacent to the
 * indicator.
 *
 * The floor here is 3, not the 4.5 the derivation aims at. A theme author who writes a quieter
 * legal ring keeps it; only an illegal one was re-picked, which was two of the eleven.
 */
describe('the edit-row focus ring is visible against what it outlines', () => {
  const withSections = THEMES.filter(({ colors }) => colors.sections?.resultViewer);

  it('measured the themes that set the token, and no more', () => {
    // `DEFAULT_THEME_VALUES` writes no `sections` block, so the fallback is not in this set and
    // an empty filter would pass every case below in silence.
    expect(withSections.length).toBe(12);
  });

  it('clears the 3:1 focus floor on the field and on the overlay', () => {
    for (const { id, colors } of withSections) {
      const section = colors.sections?.resultViewer as Record<string, unknown>;
      for (const surface of ['editingInputBackground', 'editingOverlayBackground']) {
        expect(
          at(section['editingInputFocus'], section[surface]),
          `${id}: editingInputFocus on ${surface}`
        ).toBeGreaterThanOrEqual(NON_TEXT_MIN);
      }
    }
  });

  /**
   * And it has to be louder than the hairline it replaces on focus, or the ring says nothing.
   * `editingInputBorder` is a plain border at 1.1-2.6:1 across the built-ins.
   */
  it('is louder than the resting border of the same field', () => {
    for (const { id, colors } of withSections) {
      const section = colors.sections?.resultViewer as Record<string, unknown>;
      const field = section['editingInputBackground'];
      expect(
        at(section['editingInputFocus'], field) - at(section['editingInputBorder'], field),
        `${id}: focus ring against resting border`
      ).toBeGreaterThan(0.5);
    }
  });
});

/**
 * A DERIVED palette has to clear the same floors as a written one.
 *
 * Everything above measures `getBuiltInThemes()`, which is twelve hand-written literals. It is
 * not all a user looks at: a custom theme, and every "Regenerate Colors" in the theme
 * editor, is `derivePaletteColors` output. That path was never measured, and it shipped a chart
 * series at 2.48:1 on Monghoul Dark's own background — a hue-offset table applied a yellow's
 * lightness cut to an indigo, because an offset cannot know the absolute hue it landed on.
 *
 * The four seeds are one per quadrant of the wheel. The old table passed for a red brand and
 * failed for the other three, so a single-seed case is exactly what would have missed it.
 */
describe('a derived palette clears the same floors as a written one', () => {
  const SEEDS = [
    { name: 'green brand on dark', brand: '#2cba7a', background: '#18181c', foreground: '#e1e4e8' },
    { name: 'red brand on dark', brand: '#e45858', background: '#18181c', foreground: '#e1e4e8' },
    { name: 'blue brand on dark', brand: '#4d86e2', background: '#141821', foreground: '#e6e9f0' },
    { name: 'amber brand on light', brand: '#a7671a', background: '#fafaf8', foreground: '#1c2421' }
  ];

  /**
   * Every seed under every generation style (2026-09-23). A style chooses hue and saturation
   * and the solvers still choose lightness, so the floors are supposed to hold by construction
   * — this sweep is what makes "supposed to" a measurement, per the pitfall's lesson that a
   * single configuration is exactly what misses a style-specific failure.
   */
  const STYLES = ['balanced', 'vibrant', 'soft', 'tonal', 'mono'] as const;
  const CASES = SEEDS.flatMap((seed) =>
    STYLES.map((style) => ({ ...seed, style, name: `${seed.name} · ${style}` }))
  );

  describe.each(CASES)('$name', (seed) => {
    const derived = derivePaletteColors(seed) as ThemeColors;

    /**
     * The derived themes are held to the same assertion as the built-ins above. Without it,
     * `foregroundTertiary` sat at 1.7-2.5:1 in every generated theme while the built-ins passed.
     */
    it('holds every text tier to 4.5:1 on all three surfaces, in tier order', () => {
      for (const token of TEXT_TIERS) {
        for (const surface of ALL_SURFACES) {
          const ratio = at(derived[token], derived[surface]);
          expect({ token, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
      const onBg = (token: Token) => at(derived[token], derived.background);
      expect(onBg('foreground')).toBeGreaterThanOrEqual(onBg('foregroundSecondary'));
      expect(onBg('foregroundSecondary')).toBeGreaterThanOrEqual(onBg('foregroundTertiary'));
    });

    it('holds the section text to 4.5:1 on the ground it is painted on', () => {
      const viewer = derived.sections?.resultViewer as Record<string, unknown>;
      for (const token of ['jsonNullColor', 'treeExpanderColor']) {
        for (const surface of TEXT_SURFACES) {
          const ratio = at(viewer[token], derived[surface]);
          expect({ token, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
      const indexes = derived.sections?.indexes as Record<string, unknown>;
      expect(at(indexes['sizeBadgeText'], indexes['sizeBadgeBackground'])).toBeGreaterThanOrEqual(
        TEXT_MIN
      );
    });

    it('gives every chart series 3:1 on both content surfaces, and keeps them distinct', () => {
      const series = (derived.chartColors ?? []).map(literal);
      expect(series).toHaveLength(12);
      for (const [i, hex] of series.entries()) {
        for (const surface of TEXT_SURFACES) {
          const ratio = at(hex, derived[surface]);
          expect({ i, hex, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(NON_TEXT_MIN);
        }
      }
      expect(new Set(series.map((c) => c.toLowerCase())).size).toBe(series.length);
    });

    /**
     * A BSON type label is small text in the results table, so it owes the 4.5 text floor.
     * `null`, `undefined`, `minKey` and `maxKey` shared one flat lightness and sat at 2.93:1
     * on Monghoul Dark — the four types a reader most needs to distinguish from a real value.
     */
    it('gives every BSON type label 4.5:1 on both content surfaces', () => {
      const types = Object.entries(derived.mongoTypes ?? {});
      expect(types.length).toBeGreaterThanOrEqual(22);
      for (const [type, value] of types) {
        for (const surface of TEXT_SURFACES) {
          const ratio = at(value, derived[surface]);
          expect({ type, value, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
    });

    it('gives every JSON syntax colour 4.5:1 on the surfaces the JSON view paints', () => {
      const viewer = derived.sections?.resultViewer;
      expect(viewer).toBeDefined();
      const tokens = ['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'];
      for (const token of tokens) {
        for (const surface of TEXT_SURFACES) {
          const ratio = at((viewer as Record<string, unknown>)[token], derived[surface]);
          expect({ token, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
    });

    /** Badge text sits on its badge fill, so the fill is the ground that has to be measured. */
    it('gives every index badge label 4.5:1 on its own fill', () => {
      const indexes = derived.sections?.indexes as Record<string, unknown> | undefined;
      expect(indexes).toBeDefined();
      const pairs: Array<[string, string]> = [
        ['sparseBadgeText', 'sparseBadgeBackground'],
        ['backgroundBadgeText', 'backgroundBadgeBackground'],
        ['partialBadgeText', 'partialBadgeBackground']
      ];
      for (const [text, fill] of pairs) {
        const ratio = at(indexes?.[text], indexes?.[fill]);
        expect({ text, fill, ratio }).toMatchObject({ ratio: expect.any(Number) });
        expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
      }
    });

    it('keeps the status and brand tokens legible as text', () => {
      for (const token of STATUS_AND_BRAND) {
        for (const surface of TEXT_SURFACES) {
          const ratio = at(derived[token], derived[surface]);
          expect({ token, surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
          expect(ratio).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
      expect(at(derived.actionText, derived.action)).toBeGreaterThanOrEqual(TEXT_MIN);
    });

    /**
     * The derived focus ring aims at 4.5 rather than the 3 floor, and this asserts the aim.
     *
     * A derived theme has no author to tune the token, and the ring replaced `--color-primary`,
     * which measured 4.23:1 at worst across the written themes. The old derivation was a fixed
     * `shiftLightness` of 20 TOWARD the surface, so it could not be checked against a floor at
     * all: it produced whatever the brand's lightness happened to allow.
     */
    it('gives the edit-row focus ring the visibility it took over from primary', () => {
      const section = derived.sections?.resultViewer as Record<string, unknown>;
      for (const surface of ['editingInputBackground', 'editingOverlayBackground']) {
        const ratio = at(section['editingInputFocus'], section[surface]);
        expect({ surface, ratio }).toMatchObject({ ratio: expect.any(Number) });
        expect(ratio).toBeGreaterThanOrEqual(4.5);
      }
    });
  });
});

/**
 * What the New theme form actually produces, measured whole.
 *
 * The sweep above feeds `derivePaletteColors` four hand-written grounds. The form picks its own:
 * four bases (Light, Dim, Dark, Black), four temperatures, and a high-contrast mode, and it writes
 * Monaco rules of its own. Dim is the hard one: white on a dim `backgroundSecondary` is only
 * about 10.8:1, so high contrast has less room there than anywhere else.
 *
 * Every brand runs every style on every base in both modes. The temperature and the harmony turn
 * with the case index, so each of them meets every base and every style somewhere in the set.
 */
describe('a theme from the New theme form clears its floors on every base', () => {
  const BRANDS = ['#2cba7a', '#e45858', '#4d86e2', '#f5c518'];
  const STYLES = ['balanced', 'vibrant', 'soft', 'tonal', 'mono'] as const;
  const BASES = ['light', 'dim', 'dark', 'black'] as const;
  const TEMPERATURES = ['brand', 'warm', 'cool', 'neutral'] as const;
  const HARMONIES = ['auto', 'analogous', 'complementary', 'triadic'] as const;
  const INHERIT = { fonts: DEFAULT_THEME_VALUES.fonts, monaco: { source: 'custom' as const } };

  const CASES = [false, true].flatMap((highContrast) =>
    BRANDS.flatMap((brand, b) =>
      STYLES.flatMap((style, s) =>
        BASES.map((base, i) => {
          const turn = b + s + i;
          const temperature = TEMPERATURES[turn % 4] as (typeof TEMPERATURES)[number];
          const harmony = HARMONIES[(turn + 1) % 4] as (typeof HARMONIES)[number];
          return {
            name: `${brand} · ${style} · ${base} · ${temperature} · ${harmony}${highContrast ? ' · high' : ''}`,
            seed: {
              brand,
              base,
              style,
              harmony,
              temperature,
              highContrast,
              background: '',
              foreground: '',
              accent: ''
            }
          };
        })
      )
    )
  );

  it('built every case', () => {
    expect(CASES).toHaveLength(2 * 4 * 5 * 4);
  });

  describe.each(CASES)('$name', ({ seed }) => {
    const theme = buildThemeFromSeed(seed, INHERIT);
    const c = theme.colors;
    /** The floor on `background` and `backgroundSecondary`: 4.5, or 7 under high contrast. */
    const floor = seed.highContrast ? 7 : TEXT_MIN;

    it('holds the text tiers to the floor, and 4.5 on the tertiary surface', () => {
      for (const token of TEXT_TIERS) {
        for (const surface of TEXT_SURFACES) {
          expect(at(c[token], c[surface]), `${token} on ${surface}`).toBeGreaterThanOrEqual(floor);
        }
        expect(at(c[token], c.backgroundTertiary), `${token} on tertiary`).toBeGreaterThanOrEqual(
          TEXT_MIN
        );
      }
    });

    it('holds the brand, the accent and the semantics to the floor', () => {
      for (const token of STATUS_AND_BRAND) {
        for (const surface of TEXT_SURFACES) {
          expect(at(c[token], c[surface]), `${token} on ${surface}`).toBeGreaterThanOrEqual(floor);
        }
      }
      expect(at(c.actionText, c.action)).toBeGreaterThanOrEqual(TEXT_MIN);
    });

    it('holds the BSON types and the JSON colours to the floor', () => {
      const viewer = c.sections?.resultViewer as Record<string, unknown>;
      const tokens = [
        ...Object.values(c.mongoTypes ?? {}),
        ...['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'].map(
          (key) => viewer[key]
        )
      ];
      for (const value of tokens) {
        for (const surface of TEXT_SURFACES) {
          expect(at(value, c[surface]), `${String(value)} on ${surface}`).toBeGreaterThanOrEqual(
            floor
          );
        }
      }
    });

    it('writes Monaco rules that read on the editor background', () => {
      const rules = theme.monaco.custom?.rules ?? [];
      const background = theme.monaco.custom?.colors?.['editor.background'];
      expect(rules).toHaveLength(15);
      for (const rule of rules) {
        expect(at(`#${rule.foreground}`, background), rule.token).toBeGreaterThanOrEqual(TEXT_MIN);
      }
    });

    it('keeps twelve distinct chart series at 3:1', () => {
      const series = (c.chartColors ?? []).map(literal);
      expect(new Set(series.map((hex) => hex.toLowerCase())).size).toBe(12);
      for (const hex of series) {
        for (const surface of TEXT_SURFACES) {
          expect(at(hex, c[surface])).toBeGreaterThanOrEqual(NON_TEXT_MIN);
        }
      }
    });
  });
});

/**
 * A HAND-PICKED background, which is what the sweep above cannot reach.
 *
 * Every auto base leaves room for text, so the sweep above passes even where a custom `#777777`
 * would leave the text at 3.59:1 and a BSON type at 2.82:1. A mid grey cannot carry text at all,
 * and a saturated mid tone loses more room to the brand tint, which moves a peru ground's
 * secondary surface from luminance 0.33 to 0.21. `fitGround` moves such a ground first; this
 * measures that every colour then holds.
 *
 * The greys cover the whole ramp in steps of 16, so the band that fails sits inside the set.
 */
describe('a theme on a hand-picked background clears its floors', () => {
  const GREYS = Array.from({ length: 16 }, (_, i) => {
    const byte = (8 + i * 16).toString(16).padStart(2, '0');
    return `#${byte}${byte}${byte}`;
  });
  const MID_TONES = ['#6a5acd', '#778899', '#8fbc8f', '#cd853f', '#4a6a8a', '#8a4a6a'];
  const INHERIT = { fonts: DEFAULT_THEME_VALUES.fonts, monaco: { source: 'custom' as const } };
  const CASES = [false, true].flatMap((highContrast) =>
    ['#2cba7a', '#4d86e2', '#808080'].flatMap((brand) =>
      (['balanced', 'tonal', 'mono'] as const).flatMap((style) =>
        [...GREYS, ...MID_TONES].map((background) => ({
          name: `${background} · ${brand} · ${style}${highContrast ? ' · high' : ''}`,
          seed: {
            brand,
            base: 'dark' as const,
            style,
            harmony: 'auto' as const,
            temperature: 'brand' as const,
            highContrast,
            background,
            foreground: '',
            accent: ''
          }
        }))
      )
    )
  );

  it.each(CASES)('$name', ({ seed }) => {
    const theme = buildThemeFromSeed(seed, INHERIT);
    const c = theme.colors;
    const floor = seed.highContrast ? 7 : TEXT_MIN;
    const viewer = c.sections?.resultViewer as Record<string, unknown>;
    const mainText = [
      ...TEXT_TIERS.map((token) => c[token]),
      ...STATUS_AND_BRAND.map((token) => c[token]),
      ...Object.values(c.mongoTypes ?? {}),
      ...['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'].map(
        (key) => viewer[key]
      )
    ];
    for (const value of mainText) {
      for (const surface of TEXT_SURFACES) {
        expect(at(value, c[surface]), `${String(value)} on ${surface}`).toBeGreaterThanOrEqual(
          floor
        );
      }
    }
    for (const token of TEXT_TIERS) {
      expect(at(c[token], c.backgroundTertiary)).toBeGreaterThanOrEqual(TEXT_MIN);
    }
    for (const rule of theme.monaco.custom?.rules ?? []) {
      expect(at(`#${rule.foreground}`, c.background), rule.token).toBeGreaterThanOrEqual(TEXT_MIN);
    }
    const series = (c.chartColors ?? []).map(literal);
    expect(new Set(series.map((hex) => hex.toLowerCase())).size).toBe(12);
    for (const hex of series) {
      expect(at(hex, c.background)).toBeGreaterThanOrEqual(NON_TEXT_MIN);
    }

    /*
     * The second codex review's two regressions of the first fit. A moved ground stays on its
     * own side of the light/dark line (a `#777777` went dark under high contrast), and the syntax
     * colours do not collapse into one (Mono's four JSON tokens all became `#080808`).
     */
    expect(isDarkColor(literal(c.background))).toBe(isDarkColor(seed.background));
    const channels = (hex: unknown) => colorToRgba(literal(hex));
    const gap = (a: unknown, b: unknown) => {
      const x = channels(a);
      const y = channels(b);
      return x && y ? Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b)) : 0;
    };
    const json = ['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'].map(
      (key) => viewer[key]
    );
    const types = c.mongoTypes ?? {};
    const groups =
      seed.style === 'mono'
        ? [json, [types.string, types.dbRef, types.regexp, types.object]]
        : [json];
    for (const group of groups) {
      for (const [i, a] of group.entries()) {
        for (const b of group.slice(i + 1)) {
          expect(gap(a, b), `${String(a)} and ${String(b)}`).toBeGreaterThanOrEqual(5);
        }
      }
    }

    // Every index badge's text on its own fill, the unique one composited (third codex review).
    const indexes = c.sections?.indexes as Record<string, unknown>;
    const uniqueFill = compositeOver(literal(c.primary), 0.15, literal(c.background));
    expect(at(indexes['uniqueBadgeText'], uniqueFill), 'unique badge').toBeGreaterThanOrEqual(
      floor
    );
    for (const kind of ['sparse', 'background', 'partial', 'size']) {
      expect(
        at(indexes[`${kind}BadgeText`], indexes[`${kind}BadgeBackground`]),
        `${kind} badge`
      ).toBeGreaterThanOrEqual(floor);
    }
  });
});

/**
 * Monaco's `comment` token.
 *
 * A Monaco rule is not a theme COLOUR. The tokens above are `colors.*` and are composited against
 * `colors.background*`; a Monaco rule is a bare hex in `monaco.custom.rules` drawn on
 * `monaco.custom.colors['editor.background']`, which is a different surface. Hand-written comment
 * colours measured from 2.61:1 (Paper) to 4.46:1 (Sandstone) against it.
 *
 * A dimmed comment is a real editor convention, and it is held to the TEXT floor anyway: a comment
 * is prose a person reads, not a border or a dot. The fitted values move lightness only, so each
 * theme keeps its comment hue: the largest drift is 3.2 degrees, on Sandstone, whose comment is
 * nearly grey.
 *
 * `generateMonacoTheme` passes `cfg.custom.rules` through untouched. A theme from the New theme
 * form, and every Regenerate, derives its rules from its own fitted colours (`deriveMonacoRules`),
 * and the New theme sweep above measures those. This block measures the twelve written themes,
 * whose rules are hand-written.
 */
describe('the editor comment is legible in every theme', () => {
  const withMonacoRules = getBuiltInThemes().filter((t) =>
    t.monaco?.custom?.rules?.some((r) => r.token === 'comment')
  );

  it('measured the themes that write a comment rule, and no more', () => {
    // An empty filter would pass every case below in silence.
    expect(withMonacoRules.length).toBe(12);
  });

  it('clears the 4.5:1 text floor against its own editor background', () => {
    for (const theme of withMonacoRules) {
      const rule = theme.monaco?.custom?.rules?.find((r) => r.token === 'comment');
      const background = theme.monaco?.custom?.colors?.['editor.background'];
      expect(background, `${theme.id}: no editor.background to measure against`).toBeTruthy();
      expect(
        at(`#${rule?.foreground}`, background),
        `${theme.id}: monaco comment on editor.background`
      ).toBeGreaterThanOrEqual(TEXT_MIN);
    }
  });

  /**
   * And it stays the quietest token in the editor, or the fit has changed what a comment MEANS.
   * `variable` is the ordinary code colour every theme sets.
   */
  it('is still quieter than ordinary code', () => {
    for (const theme of withMonacoRules) {
      const rules = theme.monaco?.custom?.rules ?? [];
      const comment = rules.find((r) => r.token === 'comment');
      const variable = rules.find((r) => r.token === 'variable');
      const background = theme.monaco?.custom?.colors?.['editor.background'];
      if (!variable) continue;
      expect(
        at(`#${comment?.foreground}`, background),
        `${theme.id}: comment is not quieter than variable`
      ).toBeLessThan(at(`#${variable.foreground}`, background));
    }
  });
});

/**
 * The same 4.5:1 floor the DERIVED theme owes its type labels, owed by the themes a user picks.
 *
 * The derived case above ("gives every BSON type label 4.5:1 on both content surfaces") does not
 * cover the written themes, and measured unfitted, nearly all of them fell below the floor (Nord
 * Aurora on 17 of its 22 types, worst `array` and `dbRef` at 2.46:1).
 *
 * Each written colour keeps its hue and saturation and moves only its lightness, away from the
 * theme's own surfaces, stopping at the first value that clears: the same rule `fitLightness`
 * follows in `palette.ts`, and the same 4.6 / 4.8 targets, so a written theme and a derived one are
 * solved to one number.
 *
 * ## Why two themes are exempt
 *
 * Rose Pine and Catppuccin Mocha are ports of published palettes. Their colours are not this
 * product's to change: a theme named after someone else's palette and then adjusted is no longer
 * that palette, and a user who picks it is asking for the original. They are listed by id rather
 * than filtered by a property, so adding a theme here is a visible edit that has to be argued for.
 * Nord Aurora is fitted: each colour keeps its Nord hue and is lifted to the floor.
 */
describe('a BSON type label is small text, in every theme a user can pick', () => {
  /** Ports of published palettes — see the header. Their colours are not ours to fit. */
  const PORTED_PALETTES = new Set(['rose-pine', 'catppuccin-mocha']);

  const written = getBuiltInThemes();
  const fitted = written.filter((t) => !PORTED_PALETTES.has(t.id));

  it('exempts two themes and no more, and each one exists', () => {
    expect(PORTED_PALETTES.size).toBe(2);
    for (const id of PORTED_PALETTES) {
      expect(
        written.some((t) => t.id === id),
        `${id} is exempt from the contrast floor and is not a built-in theme`
      ).toBe(true);
    }
    // An empty or shrunken list would pass every case below in silence.
    expect(fitted.length).toBe(written.length - 2);
    expect(fitted.length).toBeGreaterThanOrEqual(9);
  });

  it('clears 4.5:1 on both content surfaces', () => {
    for (const theme of fitted) {
      const types = Object.entries(theme.colors.mongoTypes ?? {});
      expect(types.length, `${theme.id}: no type colours to measure`).toBeGreaterThanOrEqual(22);
      for (const [type, value] of types) {
        for (const surface of TEXT_SURFACES) {
          expect(
            at(value, theme.colors[surface]),
            `${theme.id}: ${type} on ${surface}`
          ).toBeGreaterThanOrEqual(TEXT_MIN);
        }
      }
    }
  });

  /**
   * The grid paints a value on three rows: the plain one, the alternate one and the hovered one.
   * SQL cells share these colours (an `int4` is `int32`, a `numeric` is `decimal128`). The two
   * content surfaces above missed the hovered row, which is the lightest in a dark theme, and Nord
   * Aurora's numbers read at 2.14:1 there (2026-11-07).
   */
  it('clears 4.5:1 on every row of the result grid', () => {
    for (const theme of fitted) {
      const viewer = theme.colors.sections?.resultViewer;
      const rows = [
        theme.colors.background,
        viewer?.rowAlternateBackground ?? theme.colors.background,
        viewer?.rowHoverBackground ?? theme.colors.background
      ];
      for (const [type, value] of Object.entries(theme.colors.mongoTypes ?? {})) {
        for (const row of rows) {
          expect(at(value, row), `${theme.id}: ${type} on ${String(row)}`).toBeGreaterThanOrEqual(
            TEXT_MIN
          );
        }
      }
    }
  });

  /** The JSON view paints keys and values in its own colours, on the plain and alternate rows. */
  it("clears 4.5:1 for the JSON view's colours", () => {
    for (const theme of fitted) {
      const viewer = (theme.colors.sections?.resultViewer ?? {}) as Record<string, unknown>;
      const rows = [
        theme.colors.background,
        viewer['rowAlternateBackground'] ?? theme.colors.background
      ];
      for (const key of [
        'jsonKeyColor',
        'jsonStringColor',
        'jsonNumberColor',
        'jsonBooleanColor',
        'jsonNullColor'
      ]) {
        const value = viewer[key];
        if (value === undefined) continue;
        for (const row of rows) {
          expect(at(value, row), `${theme.id}: ${key} on ${String(row)}`).toBeGreaterThanOrEqual(
            TEXT_MIN
          );
        }
      }
    }
  });

  /**
   * The constraint the fit could break, and the reason Ink and Paper were the risky two: they are
   * monochrome ramps carrying exactly TWO type colours between them — one for every value type and
   * one for absence — so raising the absence grey walks it straight towards the only other colour
   * in the map. Distinctness cannot be asserted type by type here, because sharing is deliberate
   * everywhere: `long`, `int32`, `double` and `decimal128` are one colour on purpose in every
   * polychrome theme, and in a monochrome ramp so is everything else. What may never happen is
   * absence landing ON a value.
   */
  it('keeps absence a different colour from every value type', () => {
    for (const theme of fitted) {
      const types = theme.colors.mongoTypes ?? {};
      const absence = String(types.null).toLowerCase();
      for (const [type, value] of Object.entries(types)) {
        if (['null', 'undefined', 'minKey', 'maxKey'].includes(type)) continue;
        expect(String(value).toLowerCase(), `${theme.id}: ${type} is the absence colour`).not.toBe(
          absence
        );
      }
    }
  });

  /**
   * And absence still reads as absence. Raising a near-grey to the floor is only safe while it
   * stays quiet; past that a `null` shouts as loudly as a value. "Quieter than every value type"
   * is NOT true today: in Monghoul Dark, `null` has more contrast than `boolean`. So the bound is
   * the loudest colour in the map, which every theme clears.
   */
  it('never makes absence the loudest colour in the map', () => {
    for (const theme of fitted) {
      const map = theme.colors.mongoTypes ?? {};
      const bg = theme.colors.background;
      const loudest = Math.max(...Object.values(map).map((value) => at(value, bg)));
      expect(at(map.null, bg), `${theme.id}: absence is the loudest type colour`).toBeLessThan(
        loudest
      );
    }
  });

  /**
   * The fallback carries no `mongoTypes` at all — it is `Partial`, and a theme that omits it gets
   * the derived map at resolve time. Asserted rather than assumed, because the loop above skips a
   * theme with an empty map and would say nothing about it.
   */
  it('measures written maps, and the fallback has none to measure', () => {
    expect(DEFAULT_THEME_VALUES.colors.mongoTypes).toBeUndefined();
  });
});

/**
 * A chip's label and its edge.
 *
 * A label in a status token on a ground that mixes that SAME token into the surface converges:
 * the mix moves the ground toward the text, 25 of 72 combinations measured under 4.5:1, worst
 * 3.55:1, and no tint percentage fixes it (Sandstone reaches 0% on all five coloured variants). So
 * `Badge` has no ground and carries `--color-border-control` instead.
 *
 * The cases above measure a TOKEN against a SURFACE and cannot see a pair whose surface is made
 * out of the token. The recipe is gatable because it composites nothing: the label sits on a plain
 * surface, which is what `STATUS_AND_BRAND` already covers, and the edge is the solved control
 * border, which `controlBorderColor` already covers. This block is the assertion that `Badge` keeps
 * using those two and not something of its own.
 */
describe('a Badge label is legible on the surfaces a badge is drawn on', () => {
  /** `var(--color-foreground-secondary)` → `foregroundSecondary`. */
  const tokenOf = (cssVar: string): Token => {
    const name = cssVar.replace(/^var\(--color-/, '').replace(/\)$/, '');
    return name.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase()) as Token;
  };

  /** The two surfaces a chip is ever drawn on: the tables, and the modals and panes. */
  const CHIP_SURFACES = ['background', 'backgroundSecondary'] as const;

  const VARIANTS = Object.entries(BADGE_VARIANT_FG) as Array<[string, string]>;

  it('names a token this file knows, for every variant', () => {
    // The guard on the guard: a variant painted with a literal or a `color-mix` would resolve to
    // a key that is not in `ThemeColors`, and every ratio below would silently measure
    // `undefined`. Six variants today.
    expect(VARIANTS.length).toBeGreaterThanOrEqual(6);
    for (const [name, value] of VARIANTS) {
      expect(value, `${name} is not a plain token`).toMatch(/^var\(--color-[a-z-]+\)$/);
      expect(
        typeof DEFAULT_THEME_VALUES.colors[tokenOf(value)],
        `${name} → ${tokenOf(value)}`
      ).toBe('string');
    }
  });

  describe.each(THEMES)('$id', ({ colors }) => {
    it.each(VARIANTS)('%s reads at 4.5:1 or better', (_name, value) => {
      for (const surface of CHIP_SURFACES) {
        expect(at(colors[tokenOf(value)], colors[surface])).toBeGreaterThanOrEqual(TEXT_MIN);
      }
    });

    it('draws an edge that is visible on both of them', () => {
      const edge = controlBorderColor(
        String(colors.border),
        String(colors.foreground),
        String(colors.backgroundSecondary)
      );
      // A dark theme's edge is softer on purpose (`CONTROL_BORDER_TARGET_DARK`). The other chip
      // surface is a shade off the fill the edge was solved on, so it gets a little room.
      const floor = isDarkColor(String(colors.backgroundSecondary))
        ? CONTROL_BORDER_TARGET_DARK - 0.3
        : NON_TEXT_MIN;
      for (const surface of CHIP_SURFACES) {
        expect(at(edge, colors[surface])).toBeGreaterThanOrEqual(floor);
      }
    });
  });

  /**
   * What the old recipe measured, kept as a live number rather than a sentence. It is the reason
   * the ground is gone, and it fails the floor in five themes — so if anyone reinstates the tint
   * this case says what it costs.
   */
  it('is the reason the hue tint is gone', () => {
    const mix = (top: string, pct: number, bottom: string) => {
      const a = colorToRgba(top);
      const b = colorToRgba(bottom);
      if (!a || !b) throw new Error('unparseable colour');
      const f = pct / 100;
      const ch = (x: number, y: number) => Math.round(x * f + y * (1 - f));
      return rgbaToHex(ch(a.r, b.r), ch(a.g, b.g), ch(a.b, b.b));
    };
    let under = 0;
    for (const { colors } of THEMES) {
      for (const token of ['primary', 'info', 'success', 'warning', 'error'] as Token[]) {
        const ground = mix(literal(colors[token]), 14, literal(colors.backgroundSecondary));
        if (at(colors[token], ground) < TEXT_MIN) under += 1;
      }
    }
    // 25 of 60 coloured pairs, at the 14% that five of the six variants shared.
    expect(under).toBeGreaterThan(15);
  });
});

/**
 * The chosen row of a list: what `Select`, `Dropdown` and the menus paint on `--color-selection`.
 *
 * `Select` painted its chosen option `text-primary` on that ground, under 4.5:1 in five themes
 * (Sandstone 4.14, Arctic Light 4.15). The token cases above cannot see it, because the pair is
 * two tokens a component put together. So this block reads each component's own class recipe,
 * turns its `bg-*` and `text-*` classes back into tokens, and measures the pair over the list's
 * surface, `backgroundTertiary`. A recipe that goes back to `text-primary` fails here.
 */
describe('the chosen row of a list reads on its selection ground', () => {
  const KNOWN = new Set(Object.keys(DEFAULT_THEME_VALUES.colors));
  /** `bg-selection text-foreground px-3` → `{ ground: 'selection', text: 'foreground' }`. */
  const tokensOf = (classes: string) => {
    const pick = (prefix: string) => {
      const found = classes
        .split(/\s+/)
        .filter((c) => c.startsWith(prefix))
        .map((c) => c.slice(prefix.length).replace(/-([a-z])/g, (_, x: string) => x.toUpperCase()))
        .filter((name) => KNOWN.has(name));
      expect(found, `${prefix} in "${classes}"`).toHaveLength(1);
      return found[0] as Token;
    };
    return { ground: pick('bg-'), text: pick('text-') };
  };

  const ROWS: Array<[string, string]> = [
    ['Select option', selectOptionRow({ selected: true })],
    ['Select option detail', `bg-selection ${selectOptionDetail({ selected: true })}`],
    ['Dropdown option', dropdownOptionRow({ selected: true, highlighted: false })],
    ['Dropdown option, highlighted', dropdownOptionRow({ selected: true, highlighted: true })],
    ['menu choice', menuItemClasses({ id: 'a', label: 'A', active: true })],
    [
      'menu choice, focused',
      menuItemClasses({ id: 'a', label: 'A', active: true }, { focused: true })
    ],
    [
      'menu danger row, focused',
      menuItemClasses({ id: 'a', label: 'A', danger: true }, { focused: true })
    ]
  ];

  it('found a ground and a text token in every recipe', () => {
    for (const [, classes] of ROWS) tokensOf(classes);
  });

  describe.each(THEMES)('$id', ({ colors }) => {
    it.each(ROWS)('%s reads at 4.5:1', (_name, classes) => {
      const { ground, text } = tokensOf(classes);
      const fill = literal(colors[ground]);
      const blend = compositeOver(
        fill,
        colorToRgba(fill)?.a ?? 1,
        literal(colors.backgroundTertiary)
      );
      expect(at(colors[text], blend)).toBeGreaterThanOrEqual(TEXT_MIN);
    });

    /** The check mark carries the choice in primary, so it owes the 3:1 of a graphic. */
    it('draws the check mark visibly on the selection ground', () => {
      const fill = literal(colors.selection);
      const blend = compositeOver(
        fill,
        colorToRgba(fill)?.a ?? 1,
        literal(colors.backgroundTertiary)
      );
      expect(at(colors.primary, blend)).toBeGreaterThanOrEqual(NON_TEXT_MIN);
    });
  });
});

/**
 * The type badge of the Tree view, the sidebar and the catalog details is the type's colour on the
 * row's own ground. The cases above hold that colour to 4.5:1 on the rows. A wash of the colour
 * under the label and an opacity over it moved both toward each other: 3.37:1 in Monghoul Light,
 * and 19 to 24 types under 4.5:1 in four themes. The recipe is CSS, so this reads the rule.
 */
describe('the type badge draws its colour at full strength on the row', () => {
  const css = readRendererSource('assets/main.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = css.match(/\.tree-type-badge\s*\{([^}]*)\}/)?.[1];

  it('has no ground and no opacity of its own', () => {
    expect(rule).toContain('color: var(--badge-color)');
    expect(rule).not.toMatch(/opacity|background/);
  });
});
