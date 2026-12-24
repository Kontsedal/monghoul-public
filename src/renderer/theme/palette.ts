/** Palette derivation: expands a few seed colours into full theme defaults, each overridable. */

import {
  colorAtHue,
  colorToHsl,
  compositeOver,
  contrastText,
  fitLightness,
  fitToFloors,
  hslHueForPerceivedHue,
  hslToHex,
  isAchromatic,
  midpoint,
  perceivedHue,
  shiftLightness,
  tintWithHue,
  withAlpha
} from './colorMath';
import { colorToRgba, contrastRatio, isDarkColor, rgbaToHex } from './colors';
import { deriveSectionColors, reachableLadder, UNIQUE_FILL_ALPHA } from './sections';
import { HARMONY_TURN, paletteRecipe, type StyleRecipe, styleRecipe, TEXT_FLOOR } from './styles';
import type { ThemeColors, ThemePalette, ThemeStyle } from './types';

// Default semantic colors for dark & light palettes

const DARK_SEMANTICS = {
  error: '#ef4444',
  warning: '#f59e0b',
  success: '#22c55e',
  info: '#3b82f6'
};

const LIGHT_SEMANTICS = {
  error: '#dc2626',
  warning: '#d97706',
  success: '#16a34a',
  info: '#2563eb'
};

// MongoDB type color generation — hue-rotated from brand

/**
 * Fourteen hue steps, one per distinct type colour: 22 type names, with dates, fixed-width numerics
 * and absence types sharing a colour each.
 */
const TYPE_HUE_STEP = 360 / 14;

/**
 * Every type colour is fitted to 4.8:1 on both content surfaces. Offsets are perceptual degrees
 * from the brand.
 */
function deriveMongoTypeColors(
  brand: string,
  dark: boolean,
  surfaces: string[],
  recipe: StyleRecipe
): Partial<Record<string, string>> {
  const hsl = colorToHsl(brand);
  if (!hsl) return {};

  const baseH = hsl.h;
  const baseSat = Math.max(recipe.mongoSat[0], Math.min(recipe.mongoSat[1], hsl.s));
  const target = dark ? recipe.mongoTarget.dark : recipe.mongoTarget.light;
  const basePerceived = perceivedHue(baseH);
  // `step` counts fourteenths of the wheel. Under `mono` a slot is a contrast rung instead, as the
  // Ink and Paper themes do.
  const monoLadder = recipe.mono
    ? reachableLadder(recipe.monoTypeLadder, surfaces, recipe.textFloor)
    : [];
  const at = (step: number, sat = baseSat) => {
    if (recipe.mono) {
      return fitLightness(0, 0, monoLadder[step % monoLadder.length] ?? target, surfaces);
    }
    return fitLightness(
      hslHueForPerceivedHue((basePerceived + step * TYPE_HUE_STEP) % 360),
      Math.max(0, sat),
      target,
      surfaces
    );
  };
  const muted = fitLightness(baseH, recipe.absenceSat, target, surfaces);

  /* The slot order keeps families adjacent; string holds slot 0, the brand hue. */
  return {
    string: at(0), // the brand itself
    dbRef: at(1), // one step off `string`, which it must not be mistaken for
    regexp: at(2),
    object: at(3), // its own slot, next to `regexp` rather than on it
    objectId: at(4),
    date: at(5),
    timestamp: at(5), // shares with `date`
    number: at(6), // the far side of the wheel from the brand
    long: at(7, baseSat - 5), // the fixed-width numerics, one step off `number` and quieter
    int32: at(7, baseSat - 5),
    double: at(7, baseSat - 5),
    decimal128: at(7, baseSat - 5),
    uuid: at(8),
    boolean: at(9),
    symbol: at(10),
    binary: at(11),
    array: at(12),
    code: at(13, baseSat - 10), // the last step before the brand, and quieter than `string`
    null: muted, // absence, in a near-grey off the brand hue
    undefined: muted,
    minKey: muted,
    maxKey: muted,
    interval: at(5), // PostgreSQL's interval, with the temporal ones
    other: at(10) // the other PostgreSQL types, with `symbol` (a theme can part them)
  };
}

// Chart series colors — 12 hue-rotated from brand, perceptually compensated

/**
 * Twelve 30-degree hue offsets, ordered so consecutive series sit half a wheel apart: series 1 and
 * 2 are compared most. `fitLightness` sets each against the theme's surfaces.
 */
const CHART_HUE_OFFSETS = [0, 180, 60, 240, 120, 300, 30, 210, 90, 270, 150, 330];

/**
 * Twelve series fitted to equal contrast on both content surfaces, so no series shouts or hides.
 * `surfaces` is `background` and `backgroundSecondary`.
 */
export function deriveChartColors(
  brand: string,
  dark: boolean,
  surfaces: string[],
  style?: ThemeStyle
): string[] {
  const hsl = colorToHsl(brand);
  if (!hsl) return [];
  const recipe = styleRecipe(style);

  /*
   * Mono: a lightness ladder in twelve even steps from the grey that first clears the floor, away
   * from the surfaces, so every rung clears it.
   */
  if (recipe.mono) {
    const floor = dark ? recipe.chartTarget.dark : recipe.chartTarget.light;
    const first = colorToRgba(fitLightness(0, 0, floor, surfaces));
    /* Spaced in bytes, not HSL points, which can round two rungs onto one grey. */
    const startByte = first?.r ?? (dark ? 150 : 100);
    const endByte = dark ? 245 : 16;
    const stepBytes = (endByte - startByte) / (CHART_HUE_OFFSETS.length - 1);
    return CHART_HUE_OFFSETS.map((_, i) => {
      const channel = Math.round(startByte + stepBytes * i);
      return rgbaToHex(channel, channel, channel);
    });
  }

  const baseH = hsl.h;
  const baseSat = Math.max(recipe.chartSat[0], Math.min(recipe.chartSat[1], hsl.s));
  const target = dark ? recipe.chartTarget.dark : recipe.chartTarget.light;

  // The offsets are perceptual degrees, so the brand's own hue is read in that space and each
  // step is converted back to the HSL hue that lands there.
  const basePerceived = perceivedHue(baseH);

  return CHART_HUE_OFFSETS.map((offset) =>
    fitLightness(hslHueForPerceivedHue((basePerceived + offset) % 360), baseSat, target, surfaces)
  );
}

// Derive full colors from palette

/**
 * A background that can carry the theme: the given one if `groundHolds`, else the nearest
 * lightness that does, on the same side of light and dark. It moves only a failing hand-picked
 * ground, as little as it can. Memoised: the form derives per keystroke.
 */
export function fitGround(background: string, palette: GroundPalette): string {
  const key = JSON.stringify([background, palette]);
  const known = groundCache.get(key);
  if (known) return known;
  const fitted = solveGround(background, palette);
  if (groundCache.size >= GROUND_CACHE_SIZE) {
    const oldest = groundCache.keys().next().value;
    if (oldest !== undefined) groundCache.delete(oldest);
  }
  groundCache.set(key, fitted);
  return fitted;
}

const GROUND_CACHE_SIZE = 256;
const groundCache = new Map<string, string>();

function solveGround(background: string, palette: GroundPalette): string {
  const hsl = colorToHsl(background);
  if (!hsl || hasAmpleRoom(background, palette) || groundHolds(palette, background)) {
    return background;
  }

  const at = (lightness: number) => hslToHex(hsl.h, hsl.s, lightness);
  const direction = isDarkColor(background) ? -1 : 1;
  const end = direction < 0 ? 0 : 100;
  /* Walk out in steps of 2, then narrow the last step: holding is not monotonic, so a binary
     search would overshoot. */
  let failing = hsl.l;
  for (let lightness = hsl.l + direction * 2; ; lightness += direction * 2) {
    const candidate = direction < 0 ? Math.max(end, lightness) : Math.min(end, lightness);
    if (groundHolds(palette, at(candidate))) {
      let holding = candidate;
      while (Math.abs(holding - failing) > 0.5) {
        const middle = (failing + holding) / 2;
        if (groundHolds(palette, at(middle))) holding = middle;
        else failing = middle;
      }
      return at(holding);
    }
    if (candidate === end) return at(end);
    failing = candidate;
  }
}

/**
 * A fast accept for a ground with so much room that `groundHolds` cannot fail, skipping a full
 * derive. 7:1 is not enough: a Balanced `#484848` collapses the JSON colours. The contrast sweeps
 * catch a wrong accept.
 */
const AMPLE_ROOM = {
  standard: { main: 12, tertiary: 9 },
  high: { main: 15, tertiary: 11 }
};

function hasAmpleRoom(ground: string, palette: GroundPalette): boolean {
  const recipe = paletteRecipe(palette.style, palette.highContrast);
  const room = AMPLE_ROOM[palette.highContrast ? 'high' : 'standard'];
  const [second, third] = surfacesOf(ground, recipe, tintSource(palette));
  const end = isDarkColor(ground) ? '#ffffff' : '#000000';
  return (
    contrastRatio(end, ground) >= room.main &&
    contrastRatio(end, second) >= room.main &&
    contrastRatio(end, third) >= room.tertiary
  );
}

/** A palette as `fitGround` reads it. `highContrast` may be a plain boolean here. */
type GroundPalette = Omit<Partial<ThemePalette>, 'highContrast'> & { highContrast?: boolean };

/** Every text-bearing colour on `ground` against its surfaces, as ratio / floor. Worst first. */
function floorShortfall(colors: Partial<ThemeColors>, recipe: StyleRecipe): number {
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  const bg = text(colors.background) ?? '#000000';
  const main = [bg, text(colors.backgroundSecondary) ?? bg];
  const tertiary = text(colors.backgroundTertiary) ?? bg;
  const viewer = (colors.sections?.resultViewer ?? {}) as Record<string, unknown>;
  const onMain = [
    colors.foreground,
    colors.foregroundSecondary,
    colors.foregroundTertiary,
    colors.primary,
    colors.secondary,
    colors.accent,
    colors.error,
    colors.warning,
    colors.success,
    colors.info,
    ...Object.values(colors.mongoTypes ?? {}),
    viewer['jsonKeyColor'],
    viewer['jsonStringColor'],
    viewer['jsonNumberColor'],
    viewer['jsonBooleanColor']
  ];
  let worst = Number.POSITIVE_INFINITY;
  const measure = (value: unknown, surfaces: string[], floor: number) => {
    const color = text(value);
    if (!color) return;
    for (const surface of surfaces) worst = Math.min(worst, contrastRatio(color, surface) / floor);
  };
  for (const value of onMain) measure(value, main, recipe.textFloor);
  for (const tier of [colors.foreground, colors.foregroundSecondary, colors.foregroundTertiary]) {
    measure(tier, [tertiary], TEXT_FLOOR);
  }
  for (const series of colors.chartColors ?? []) measure(series, main, 3);
  /* The index badges, each text on its own fill: the unique badge's fill is the brand at 15%
     over the page, so it is measured composited. Without them a tight ground could leave the
     unique badge at 4.40:1. */
  const indexes = (colors.sections?.indexes ?? {}) as Record<string, unknown>;
  const brand = text(colors.primary);
  if (brand) {
    measure(
      indexes['uniqueBadgeText'],
      [compositeOver(brand, UNIQUE_FILL_ALPHA, bg)],
      recipe.textFloor
    );
  }
  for (const kind of ['sparse', 'background', 'partial', 'size']) {
    const fill = text(indexes[`${kind}BadgeBackground`]);
    if (fill) measure(indexes[`${kind}BadgeText`], [fill], recipe.textFloor);
  }
  return worst;
}

/** Two syntax colours count as collapsed under this many bytes apart on every channel; measured. */
const APART_BYTES = 5;

const apart = (a: unknown, b: unknown): boolean => {
  const x = typeof a === 'string' ? colorToRgba(a) : null;
  const y = typeof b === 'string' ? colorToRgba(b) : null;
  if (!x || !y) return true;
  return Math.max(Math.abs(x.r - y.r), Math.abs(x.g - y.g), Math.abs(x.b - y.b)) >= APART_BYTES;
};

const allApart = (colors: unknown[]): boolean =>
  colors.every((color, i) => colors.slice(i + 1).every((other) => apart(color, other)));

/** The JSON tokens, chart series and Mono type rungs stay apart; floors alone do not ensure it. */
function syntaxStaysApart(colors: Partial<ThemeColors>, recipe: StyleRecipe): boolean {
  const viewer = (colors.sections?.resultViewer ?? {}) as Record<string, unknown>;
  const json = ['jsonKeyColor', 'jsonStringColor', 'jsonNumberColor', 'jsonBooleanColor'].map(
    (key) => viewer[key]
  );
  const series = colors.chartColors ?? [];
  const types = colors.mongoTypes ?? {};
  const rungs = recipe.mono ? [types.string, types.dbRef, types.regexp, types.object] : [];
  return (
    allApart(json) &&
    allApart(rungs) &&
    new Set(series.map((hex) => hex.toLowerCase())).size === series.length
  );
}

/**
 * Every text-bearing colour holds its floor and syntax stays apart, tested by the derivation
 * itself.
 */
export function groundHolds(palette: GroundPalette, ground: string): boolean {
  const recipe = paletteRecipe(palette.style, palette.highContrast);
  const colors = deriveOnGround(palette, ground);
  return floorShortfall(colors, recipe) >= 1 && syntaxStaysApart(colors, recipe);
}

/** `color` when it parses, `fallback` when it does not, so a bad seed cannot poison a theme. */
const parsed = (color: string | undefined, fallback: string): string =>
  color && colorToRgba(color) ? color : fallback;

/** Surfaces tint toward the brand only under the `brand` temperature. */
function tintSource(palette: Pick<Partial<ThemePalette>, 'brand' | 'temperature'>): string | null {
  if ((palette.temperature ?? 'brand') !== 'brand') return null;
  /* A grey brand has no hue to tint with. HSL calls a grey's hue 0, so a near-black `#080000`
     brand would tint these surfaces toward red (`#282424`). */
  const brand = parsed(palette.brand, '#2cba7a');
  return isAchromatic(brand) ? null : brand;
}

/** The two derived surfaces, shared with `fitGround` so it measures the room the theme gets. */
function surfacesOf(bg: string, recipe: StyleRecipe, source: string | null): [string, string] {
  const [second, third] = isDarkColor(bg) ? recipe.surfaceStep.dark : recipe.surfaceStep.light;
  /* A tint of zero returns the colour UNTOUCHED rather than round-tripping it through HSL, so an
     untinted style cannot drift a value by a rounding step. */
  const tinted = (color: string) =>
    source && recipe.surfaceTint > 0 ? tintWithHue(color, source, recipe.surfaceTint) : color;
  return [tinted(shiftLightness(bg, second)), tinted(shiftLightness(bg, third))];
}

export function derivePaletteColors(palette: Partial<ThemePalette>): Partial<ThemeColors> {
  /* An unparseable seed colour must not flow through as itself: a brand of "garbage" would give
     `primary: "garbage"`, no BSON type colours and no chart series. */
  return deriveOnGround(palette, fitGround(parsed(palette.background, '#18181c'), palette));
}

/** The whole derivation on a ground taken AS GIVEN. `fitGround` tests candidates through it. */
function deriveOnGround(palette: GroundPalette, bg: string): Partial<ThemeColors> {
  // The style decides hue and saturation choices and the surface steps; the solvers below still
  // decide every lightness. An absent `palette.style` is `balanced` — see `styles.ts`. High
  // contrast moves only the targets, so a style keeps its character under it.
  const recipe = paletteRecipe(palette.style, palette.highContrast);
  const seedBrand = parsed(palette.brand, '#2cba7a');
  const dark = isDarkColor(bg);
  const semantics = dark ? DARK_SEMANTICS : LIGHT_SEMANTICS;

  /* The brand tints for the borders, the hover and the neutral, under the same rule as the
     surfaces (`tintSource`). A tint of zero returns the colour UNTOUCHED. */
  const brandTints = tintSource(palette) !== null;
  const tint = (color: string, source: string, amount: number) =>
    brandTints && amount > 0 ? tintWithHue(color, source, amount) : color;
  const step = (steps: { dark: number; light: number }) =>
    shiftLightness(bg, dark ? steps.dark : steps.light);
  const borderSteps = dark ? recipe.borderStep.dark : recipe.borderStep.light;

  // Surfaces — brand-tinted for cohesion instead of flat gray shifts
  const [bgSecondary, bgTertiary] = surfacesOf(bg, recipe, tintSource(palette));

  /*
   * `backgroundSecondary` is derived and lighter than a hand-written surface, so tokens are solved
   * against it.
   */
  const atTextFloor = (color: string) =>
    fitToFloors(
      color,
      [
        [bg, recipe.textFloor],
        [bgSecondary, recipe.textFloor]
      ],
      bg
    );

  /*
   * The text tiers, fitted on all three surfaces with one walk against all floors
   * (`fitToFloors`); two chained fits can walk opposite ways near the threshold.
   */
  const fitText = (color: string, target: number) =>
    fitToFloors(
      color,
      [
        [bg, target],
        [bgSecondary, target],
        [bgTertiary, TEXT_FLOOR]
      ],
      bg
    );
  const fg = fitText(parsed(palette.foreground, '#e1e4e8'), recipe.textFloor);

  // Neutral with a subtle tint from the brand for cohesion. `disabled` keeps it raw, because
  // disabled text has to look disabled; the tertiary tier is the fitted copy.
  const rawNeutral = palette.neutral || midpoint(bg, fg, 0.35);
  const neutral = tint(rawNeutral, seedBrand, recipe.neutralTint);
  const fgTertiary = fitText(neutral, recipe.textFloor);
  const secondaryTarget = Math.min(contrastRatio(fgTertiary, bg) + 1, contrastRatio(fg, bg));
  const fgSecondary = fitText(
    midpoint(fg, neutral, 0.4),
    Math.max(recipe.textFloor, secondaryTarget)
  );

  const brand = atTextFloor(seedBrand);
  const brandHsl = colorToHsl(brand);
  /** The brand turned `degrees` round the perceptual wheel, at its own saturation and lightness. */
  const turned = (degrees: number) =>
    brandHsl
      ? colorAtHue(
          hslHueForPerceivedHue((perceivedHue(brandHsl.h) + degrees) % 360),
          brandHsl.s,
          brandHsl.l
        )
      : null;
  /* Away from the brand, then back to the floor: darkening alone would make `accent` unreadable on
     a dark ground. Tonal turns 30 degrees instead. A seed `brandAlt` wins. */
  const turnedAlt = recipe.brandAlt === 'rotate30' ? turned(30) : null;
  const brandAlt = atTextFloor(
    palette.brandAlt || turnedAlt || shiftLightness(brand, dark ? -8 : 8)
  );

  /*
   * Only `accent` follows the harmony: `secondary` is the button hover, which must not flip colour.
   */
  const harmony = palette.harmony ?? 'auto';
  const accentSeed = palette.accent || (harmony === 'auto' ? null : turned(HARMONY_TURN[harmony]));
  const accent = accentSeed ? atTextFloor(accentSeed) : brandAlt;

  const border = tint(shiftLightness(bg, borderSteps[0]), brand, recipe.borderTint[0]);

  return {
    primary: brand,
    secondary: brandAlt,
    background: bg,
    foreground: fg,

    // Surfaces — subtle brand tinting for visual cohesion
    backgroundSecondary: bgSecondary,
    backgroundTertiary: bgTertiary,
    foregroundSecondary: fgSecondary,
    foregroundTertiary: fgTertiary,

    // Borders — slightly brand-tinted
    border,
    borderHover: tint(shiftLightness(bg, borderSteps[1]), brand, recipe.borderTint[1]),
    borderFocus: brand,

    // Semantics — the familiar hues, lifted to the text floor against the derived surfaces.
    // Every style keeps them: red that stops meaning danger is not a style.
    error: atTextFloor(palette.error || semantics.error),
    warning: atTextFloor(palette.warning || semantics.warning),
    success: atTextFloor(palette.success || semantics.success),
    info: atTextFloor(palette.info || semantics.info),

    // Interaction
    accent,
    action: brand,
    actionText: contrastText(brand),
    // Mono washes selection from the FOREGROUND: a brand wash is the one splash of colour that
    // style does not spend on a passive state.
    selection: withAlpha(
      recipe.mono ? fg : brand,
      dark ? recipe.selectionAlpha.dark : recipe.selectionAlpha.light
    ),
    // Search matches. Same expression as `warning` deliberately, while a theme that wants to
    // retune matches without moving its warnings has somewhere to do it.
    highlight: atTextFloor(palette.warning || semantics.warning),
    hover: tint(step(recipe.hoverStep), brand, recipe.hoverTint),
    active: step(recipe.activeStep),
    disabled: neutral,

    // MongoDB type colors — hue-rotated from brand, fitted against the surfaces they sit on
    mongoTypes: deriveMongoTypeColors(
      brand,
      dark,
      [bg, bgSecondary],
      recipe
    ) as ThemeColors['mongoTypes'],

    // Chart series colors — hue-rotated from brand, every series at one contrast
    chartColors: deriveChartColors(brand, dark, [bg, bgSecondary], palette.style),

    // Section colors — derived from base palette
    sections: deriveSectionColors(
      { bg, bgSecondary, bgTertiary, border, fg, fgSecondary },
      brand,
      dark,
      recipe
    ) as ThemeColors['sections']
  };
}
