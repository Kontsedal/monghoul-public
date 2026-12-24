/**
 * The generation styles — the parameter tables `derivePaletteColors` derives under.
 *
 * A style decides HUE and SATURATION choices and how far surfaces step; the two solvers in
 * `palette.ts` still decide every LIGHTNESS, so the WCAG floors hold for every style by the
 * same mechanism they hold for the built-ins. That split is the house rule from
 * `.wiki/pitfalls/a-hue-offset-cannot-know-the-hue-it-landed-on.md`: a style is an instruction,
 * and instructions do not get to claim contrast — the solved output does.
 *
 * `balanced` keeps the original hue and saturation choices, number for number, and a palette
 * with no `style` field resolves through it. The text floors apply to every style, `balanced`
 * included. Each of the other four moves the knobs that buy the most character for the least risk —
 * per-group saturation registers first, surface and neutral tinting second, the small accent
 * groups' hue relationships third.
 *
 * Contrast targets in a recipe may sit ABOVE the floors, never below; `mono` replaces the
 * per-group targets with ladders, because at zero saturation equal contrast is one grey.
 */

import type { ThemeHarmony, ThemeStyle, ThemeTemperature } from './types';

export interface StyleRecipe {
  /** Clamp windows the seed brand's saturation lands in, per accent group. */
  mongoSat: [number, number];
  chartSat: [number, number];
  /** JSON syntax saturation is fixed per style, as the legacy derivation fixed it. */
  jsonSat: { dark: number; light: number };

  /** Contrast targets. The solvers walk lightness until these clear; floors are the minimum. */
  mongoTarget: { dark: number; light: number };
  chartTarget: { dark: number; light: number };
  jsonTarget: { dark: number; light: number };

  /** Surface lightness steps [secondary, tertiary]; dark steps up, light steps down. */
  surfaceStep: { dark: [number, number]; light: [number, number] };
  /** How much brand bleeds into the surfaces. 0 is honest grey. */
  surfaceTint: number;
  /** Border lightness steps [border, borderHover] and their tints. */
  borderStep: { dark: [number, number]; light: [number, number] };
  borderTint: [number, number];
  hoverStep: { dark: number; light: number };
  hoverTint: number;
  activeStep: { dark: number; light: number };
  selectionAlpha: { dark: number; light: number };
  neutralTint: number;

  /**
   * JSON syntax hue offsets, in [key, string, number, boolean] order. `perceptual` offsets go
   * through the OKLab wheel; `balanced` keeps its legacy HSL offsets so its output is stable.
   */
  jsonHues: { offsets: [number, number, number, number]; perceptual: boolean };
  /** The legacy derivation quiets the string token by this much. Zero everywhere else. */
  jsonStringSatDelta: number;

  /** Index badge fill saturation; badge text is solved on the actual fill. */
  badgeFillSat: number;
  /** The near-grey the four absence types share. */
  absenceSat: number;

  /** brandAlt when the seed does not name one: the legacy lightness shift, or a 30° turn. */
  brandAlt: 'shift' | 'rotate30';

  /**
   * Everything derived is achromatic. Accent groups become contrast LADDERS — distinct greys by
   * distinct targets — and selection washes from the foreground, so brand and the semantic
   * colours are the only hues left standing.
   */
  mono: boolean;
  /** The Mono ladders, read only when `mono` is set. `withHighContrast` moves them up. */
  monoTypeLadder: readonly number[];
  monoJsonLadder: readonly number[];

  /**
   * The saturation the New theme form gives a background it picks, at the base's solved
   * lightness. It is higher on light, because saturation 12 at lightness 97 shows no colour.
   */
  seedSurfaceSat: { dark: number; light: number };

  /**
   * The floors `withHighContrast` raises. `textFloor` holds the text tiers, the brand and the
   * semantics on `background` and `backgroundSecondary`; `backgroundTertiary` keeps 4.5 in both
   * modes, because a dim tertiary surface cannot reach 7 behind white.
   */
  textFloor: number;
  badgeTextTarget: number;
  /** The edit-row focus ring, which replaces `--color-primary` on the field it outlines. */
  focusTarget: number;
}

/** WCAG 1.4.3 AA for normal text. Every text size in this app is "normal". */
export const TEXT_FLOOR = 4.5;

const BALANCED: StyleRecipe = {
  mongoSat: [45, 58],
  chartSat: [45, 62],
  jsonSat: { dark: 50, light: 46 },
  mongoTarget: { dark: 4.8, light: 4.6 },
  chartTarget: { dark: 6, light: 4.5 },
  jsonTarget: { dark: 7.5, light: 5.5 },
  surfaceStep: { dark: [5, 10], light: [-3, -6] },
  surfaceTint: 0.04,
  borderStep: { dark: [14, 22], light: [-12, -20] },
  borderTint: [0.06, 0.08],
  hoverStep: { dark: 7, light: -4 },
  hoverTint: 0.06,
  activeStep: { dark: -3, light: -8 },
  selectionAlpha: { dark: 0.18, light: 0.18 },
  neutralTint: 0.08,
  jsonHues: { offsets: [260, 40, 0, 230], perceptual: false },
  jsonStringSatDelta: -10,
  badgeFillSat: 30,
  absenceSat: 8,
  brandAlt: 'shift',
  mono: false,
  monoTypeLadder: [4.8, 6, 7.5, 9],
  monoJsonLadder: [9, 5.5, 6.5, 7.5],
  seedSurfaceSat: { dark: 10, light: 12 },
  textFloor: TEXT_FLOOR,
  badgeTextTarget: 5.5,
  focusTarget: 4.5
};

const STYLE_RECIPES: Record<ThemeStyle, StyleRecipe> = {
  balanced: BALANCED,

  /** Clear colour against quiet, untinted surfaces — the accents do the talking. */
  vibrant: {
    ...BALANCED,
    mongoSat: [60, 76],
    chartSat: [64, 80],
    jsonSat: { dark: 61, light: 57 },
    mongoTarget: { dark: 5.2, light: 4.8 },
    chartTarget: { dark: 6, light: 4.5 },
    jsonTarget: { dark: 7, light: 5.5 },
    surfaceStep: { dark: [4, 8], light: [-2, -5] },
    surfaceTint: 0,
    borderStep: { dark: [16, 24], light: [-14, -22] },
    borderTint: [0, 0],
    hoverStep: { dark: 6, light: -4 },
    hoverTint: 0.02,
    activeStep: { dark: 9, light: -7 },
    selectionAlpha: { dark: 0.22, light: 0.16 },
    neutralTint: 0,
    jsonHues: { offsets: [90, 180, 0, 270], perceptual: true },
    jsonStringSatDelta: 0,
    badgeFillSat: 24,
    seedSurfaceSat: { dark: 4, light: 5 }
  },

  /** Dusty accents and gentle layers. Charts stay a register above the syntax: twelve
   *  categories need more separation than four token roles. */
  soft: {
    ...BALANCED,
    mongoSat: [28, 40],
    chartSat: [48, 60],
    jsonSat: { dark: 32, light: 36 },
    mongoTarget: { dark: 4.8, light: 4.6 },
    chartTarget: { dark: 5.2, light: 4.5 },
    jsonTarget: { dark: 6, light: 5.2 },
    surfaceStep: { dark: [3, 6], light: [-2, -4] },
    surfaceTint: 0.03,
    borderStep: { dark: [11, 18], light: [-10, -17] },
    borderTint: [0.03, 0.04],
    hoverStep: { dark: 4, light: -3 },
    hoverTint: 0.03,
    activeStep: { dark: 7, light: -5 },
    selectionAlpha: { dark: 0.14, light: 0.1 },
    neutralTint: 0.04,
    jsonHues: { offsets: [-35, 35, 0, 160], perceptual: true },
    jsonStringSatDelta: 0,
    badgeFillSat: 12,
    absenceSat: 4,
    seedSurfaceSat: { dark: 8, light: 16 }
  },

  /** The whole workspace leans into the brand: tinted surfaces, analogous syntax, a turned
   *  companion colour. The categorical wheels stay full — see the styles consult: an analogous
   *  span leaves twelve series 8 perceptual degrees apart. */
  tonal: {
    ...BALANCED,
    mongoSat: [38, 50],
    chartSat: [52, 66],
    jsonSat: { dark: 44, light: 46 },
    mongoTarget: { dark: 5, light: 4.8 },
    chartTarget: { dark: 5.5, light: 4.5 },
    jsonTarget: { dark: 6.5, light: 5.5 },
    surfaceStep: { dark: [4, 8], light: [-3, -6] },
    surfaceTint: 0.1,
    borderStep: { dark: [14, 22], light: [-12, -20] },
    borderTint: [0.1, 0.12],
    hoverStep: { dark: 6, light: -4 },
    hoverTint: 0.1,
    activeStep: { dark: 9, light: -7 },
    selectionAlpha: { dark: 0.2, light: 0.14 },
    neutralTint: 0.12,
    jsonHues: { offsets: [-45, 45, -15, 15], perceptual: true },
    jsonStringSatDelta: 0,
    badgeFillSat: 20,
    absenceSat: 6,
    brandAlt: 'rotate30',
    seedSurfaceSat: { dark: 20, light: 45 }
  },

  /** Ink and paper: structure in greys, colour only where it acts (brand) or warns
   *  (semantics). The precedent is the built-in Ink and Paper pair. */
  mono: {
    ...BALANCED,
    mongoSat: [0, 0],
    chartSat: [0, 0],
    jsonSat: { dark: 0, light: 0 },
    mongoTarget: { dark: 4.8, light: 4.8 },
    /*
     * 3.5 — above the 3:1 non-text floor a chart series owes, and deliberately UNDER the
     * chromatic styles' targets: the ladder's twelve rungs live between the first grey that
     * clears this and the far end, and a 4.5 start leaves fewer than twelve distinct bytes on a
     * mid-grey background.
     */
    chartTarget: { dark: 3.5, light: 3.5 },
    jsonTarget: { dark: 5.5, light: 5.5 },
    surfaceStep: { dark: [5, 10], light: [-3, -7] },
    surfaceTint: 0,
    borderStep: { dark: [18, 28], light: [-18, -28] },
    borderTint: [0, 0],
    hoverStep: { dark: 7, light: -5 },
    hoverTint: 0,
    activeStep: { dark: 11, light: -9 },
    selectionAlpha: { dark: 0.16, light: 0.12 },
    neutralTint: 0,
    jsonHues: { offsets: [0, 0, 0, 0], perceptual: false },
    jsonStringSatDelta: 0,
    badgeFillSat: 0,
    absenceSat: 0,
    mono: true,
    seedSurfaceSat: { dark: 0, light: 0 }
  }
};

/** `balanced` for an absent or unknown value, so old seeds and hand-edited JSON stay stable. */
export function styleRecipe(style: ThemeStyle | undefined): StyleRecipe {
  return (style && STYLE_RECIPES[style]) || STYLE_RECIPES.balanced;
}

/**
 * A recipe with every contrast target raised to AAA, for `palette.highContrast`.
 *
 * Only targets move, so the style keeps its character: its hues, its saturation windows and its
 * surface steps are the same. Three things deliberately do not change:
 *
 * - **The chart targets.** The chromatic styles already sit at 4.5 or more, and a series is a
 *   mark, not text. Mono's 12 greys started at 4.5 on a Dim ground land about 7 bytes apart,
 *   which is twelve hexes and not twelve colours.
 * - **The `backgroundTertiary` floor**, which stays at 4.5 (see `textFloor`).
 * - **The semantic hues.** They are fitted to the raised floor, never re-picked.
 *
 * The upper targets are best effort on a Dim base: white on a dim `backgroundSecondary` is about
 * 10.8:1, so the solvers return the end of their walk there. The tests assert the floors.
 */
function withHighContrast(recipe: StyleRecipe): StyleRecipe {
  const atLeast = (
    steps: { dark: number; light: number },
    min: { dark: number; light: number }
  ) => ({
    dark: Math.max(steps.dark, min.dark),
    light: Math.max(steps.light, min.light)
  });
  const scale = (steps: [number, number]): [number, number] => [steps[0] * 1.4, steps[1] * 1.4];
  return {
    ...recipe,
    mongoTarget: atLeast(recipe.mongoTarget, { dark: 7, light: 7 }),
    jsonTarget: atLeast(recipe.jsonTarget, { dark: 7.5, light: 7 }),
    borderStep: { dark: scale(recipe.borderStep.dark), light: scale(recipe.borderStep.light) },
    selectionAlpha: {
      dark: recipe.selectionAlpha.dark + 0.06,
      light: recipe.selectionAlpha.light + 0.06
    },
    monoTypeLadder: [7, 8, 9, 10],
    monoJsonLadder: [10, 7, 8, 9],
    textFloor: 7,
    badgeTextTarget: 7,
    focusTarget: 7
  };
}

/** The recipe a palette derives under: its style, raised to AAA when it asks for it. */
export function paletteRecipe(style: ThemeStyle | undefined, highContrast?: boolean): StyleRecipe {
  const styled = styleRecipe(style);
  return highContrast ? withHighContrast(styled) : styled;
}

/** The picker's rows, in the order they read best: the default first, the loudest last. */
export const STYLE_OPTIONS: Array<{ value: ThemeStyle; label: string; description: string }> = [
  { value: 'balanced', label: 'Balanced', description: 'Even colour with a gentle brand tint' },
  { value: 'vibrant', label: 'Vibrant', description: 'Clear colour on quiet surfaces' },
  { value: 'soft', label: 'Soft', description: 'Dusty accents and gentle layers' },
  { value: 'tonal', label: 'Tonal', description: 'The whole workspace leans into the brand' },
  { value: 'mono', label: 'Mono', description: 'Ink and paper; colour only where it acts' }
];

/**
 * The Accent picker's rows. The turns are perceptual degrees from the brand. The harmony paints
 * only the `accent` token: `secondary` is the primary button's hover, and a complementary hover
 * would flip the button's colour under the pointer.
 */
export const HARMONY_OPTIONS: Array<{ value: ThemeHarmony; label: string; description: string }> = [
  { value: 'auto', label: 'Auto', description: "The style's own companion colour" },
  { value: 'analogous', label: 'Analogous', description: 'A neighbour of the brand' },
  { value: 'complementary', label: 'Complementary', description: 'The opposite side of the wheel' },
  { value: 'triadic', label: 'Triadic', description: 'A third of the wheel away' }
];

export const HARMONY_TURN: Record<Exclude<ThemeHarmony, 'auto'>, number> = {
  analogous: 30,
  complementary: 180,
  triadic: 120
};

/** The Surfaces picker's rows. */
export const TEMPERATURE_OPTIONS: Array<{
  value: ThemeTemperature;
  label: string;
  description: string;
}> = [
  { value: 'brand', label: 'Brand tint', description: 'Surfaces lean toward the brand' },
  { value: 'warm', label: 'Warm', description: 'Surfaces lean toward amber' },
  { value: 'cool', label: 'Cool', description: 'Surfaces lean toward blue' },
  { value: 'neutral', label: 'Neutral grey', description: 'No tint at all' }
];
