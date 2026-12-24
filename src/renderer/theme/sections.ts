/**
 * Section colours — the result viewer and the index badges, derived from the palette.
 *
 * The sections take the palette's own surfaces and fitted text tiers (`SectionGround`) and
 * derive their own
 * tokens from them; nothing here reads the palette seed. `reachableLadder` lives here because both
 * the sections' Mono JSON ladder and `palette.ts`'s Mono type ladder use it.
 */

import {
  colorAtHue,
  colorToHsl,
  compositeOver,
  contrastText,
  fitLightness,
  fitToContrast,
  hslHueForPerceivedHue,
  perceivedHue,
  shiftLightness,
  withAlpha
} from './colorMath';
import { contrastRatio, isDarkColor } from './colors';
import type { StyleRecipe } from './styles';
import type { ThemeColors } from './types';

/** The unique index badge's fill: the brand at this alpha over the page. */
export const UNIQUE_FILL_ALPHA = 0.15;

/**
 * A Mono ladder squeezed into the contrast `surfaces` can really give.
 *
 * Mono tells its tokens apart by contrast alone, and a ladder asks for fixed rungs (up to 9:1, or
 * 10:1 under high contrast). A tight ground cannot reach the top rungs, so the solver would return
 * the same end grey for each: on a fitted `#9d9d9d` the JSON key and boolean would both be
 * `#080808`. When the top rung is out of
 * reach, the rungs are spread evenly between the lowest one and what the surfaces allow, less a
 * small margin, so each rung stays its own grey. A ladder that fits is returned unchanged, which is
 * every ladder on every automatic base.
 */
export function reachableLadder(
  ladder: readonly number[],
  surfaces: string[],
  floor: number
): readonly number[] {
  const end = surfaces.length > 0 && isDarkColor(surfaces[0] as string) ? '#ffffff' : '#000000';
  const reach = Math.min(...surfaces.map((surface) => contrastRatio(end, surface))) - 0.25;
  const top = Math.max(...ladder);
  const bottom = Math.min(...ladder);
  if (top <= reach) return ladder;
  // The ladder keeps its own lowest rung while there is room above it, and starts at the floor
  // when there is not: a ground fitted as little as possible leaves room for the floor only.
  const low = bottom < reach - 0.5 ? bottom : floor;
  if (reach <= low) return ladder;
  return ladder.map((rung) => low + ((rung - bottom) * (reach - low)) / (top - bottom));
}

/**
 * The palette's own surfaces and text tiers, handed to the sections.
 *
 * Taken from the palette rather than stepped here, so the results table's header sits on the
 * same grey as every other `backgroundSecondary` and the secondary text is fitted.
 */
interface SectionGround {
  bg: string;
  bgSecondary: string;
  bgTertiary: string;
  border: string;
  fg: string;
  /** Already fitted by `derivePaletteColors`. */
  fgSecondary: string;
}

export function deriveSectionColors(
  { bg, bgSecondary, bgTertiary, border, fg, fgSecondary }: SectionGround,
  brand: string,
  dark: boolean,
  recipe: StyleRecipe
): NonNullable<ThemeColors['sections']> {
  const bgHsl = colorToHsl(bg);
  const brandHsl = colorToHsl(brand);
  if (!bgHsl || !brandHsl) return {};

  /*
   * The focus ring for an edit-row field, fitted rather than shifted: a fixed `shiftLightness`
   * falls under the 3:1 WCAG 1.4.11 asks of a focus indicator (2.8:1 on the two brand themes). Both
   * surfaces are passed because the ring is the field's border, between the fill and the editing
   * overlay; `fitToContrast` keeps hue and saturation and moves lightness away from both. The
   * target is 4.5, not 3, because the ring replaces `--color-primary` here, which measures 4.23:1
   * at worst across the built-ins.
   */
  const focusColor = fitToContrast(brand, recipe.focusTarget, [bgTertiary, bgSecondary]);

  // JSON syntax colors — harmonized with brand hue, and fitted rather than fixed. The JSON view
  // is the app's long-form reading surface, so its four token colours are held at one contrast
  // rather than the 5.93:1-to-10.25:1 spread a fixed lightness gives.
  //
  // The hue OFFSETS are the style's. `balanced` keeps its legacy HSL offsets so its output is
  // stable; the newer styles say theirs in perceptual degrees, and `mono` replaces the four
  // hues with the four rungs of the recipe's `monoJsonLadder` — see `styles.ts`.
  const baseH = brandHsl.h;
  const jsonSat = dark ? recipe.jsonSat.dark : recipe.jsonSat.light;
  const jsonSurfaces = [bg, bgSecondary];
  const jsonTarget = dark ? recipe.jsonTarget.dark : recipe.jsonTarget.light;
  const jsonPerceivedBase = recipe.jsonHues.perceptual ? perceivedHue(baseH) : 0;
  const jsonHue = (offset: number) =>
    recipe.jsonHues.perceptual
      ? hslHueForPerceivedHue((jsonPerceivedBase + offset + 360) % 360)
      : (baseH + offset) % 360;
  const jsonAt = (offset: number, sat = jsonSat, target = jsonTarget) =>
    fitLightness(jsonHue(offset), Math.max(0, sat), target, jsonSurfaces);
  const [keyHue, stringHue, numberHue, booleanHue] = recipe.jsonHues.offsets;
  const jsonLadder = recipe.mono
    ? reachableLadder(recipe.monoJsonLadder, jsonSurfaces, recipe.textFloor)
    : [];
  const jsonToken = (offset: number, ladderIndex: number, sat = jsonSat) =>
    recipe.mono ? jsonAt(0, 0, jsonLadder[ladderIndex]) : jsonAt(offset, sat);

  return {
    resultViewer: {
      headerBackground: bgSecondary,
      headerBorder: border,
      headerText: fg,
      rowHoverBackground: bgTertiary,
      rowAlternateBackground: dark ? shiftLightness(bg, 2) : shiftLightness(bg, -1.5),
      editingOverlayBackground: bgSecondary,
      editingInputBackground: bgTertiary,
      editingInputBorder: border,
      editingInputFocus: focusColor,
      cellPadding: bg,
      tableHeaderBackground: bgSecondary,
      tableHeaderBorder: border,
      paginationBackground: bgSecondary,
      paginationBorder: border,
      emptyStateBackground: dark ? shiftLightness(bg, 2) : shiftLightness(bg, -1.5),
      emptyStateIcon: dark ? shiftLightness(bg, 18) : shiftLightness(bg, -18),
      loadingBackground: bg,
      jsonKeyColor: jsonToken(keyHue, 0),
      jsonStringColor: jsonToken(stringHue, 1, jsonSat + recipe.jsonStringSatDelta),
      jsonNumberColor: jsonToken(numberHue, 2),
      jsonBooleanColor: jsonToken(booleanHue, 3),
      jsonNullColor: fgSecondary,
      treeExpanderColor: fgSecondary,
      treeExpanderHover: brand
    },
    indexes: (() => {
      /* Badge text is painted on its OWN badge fill, never on the page ground, so that is what
         it is fitted against. */
      const badgeSat = recipe.mono ? 0 : 52;
      /* The fit, or black or white when the fit cannot reach the target on this fill, whichever
         reads better. A tight ground can leave the unique badge's fitted text at 4.40:1 on its
         fill, and plain black or white is the most any text can reach there. `groundHolds` holds
         the result to the text floor. */
      const readableOn = (fitted: string, on: string) => {
        if (contrastRatio(fitted, on) >= recipe.badgeTextTarget) return fitted;
        const plain = contrastText(on);
        return contrastRatio(plain, on) > contrastRatio(fitted, on) ? plain : fitted;
      };
      const fill = (offset: number) =>
        colorAtHue((baseH + offset) % 360, recipe.badgeFillSat, dark ? 18 : 90);
      const text = (offset: number, on: string) =>
        readableOn(
          fitLightness((baseH + offset) % 360, badgeSat, recipe.badgeTextTarget, [on]),
          on
        );
      const uniqueFill = withAlpha(brand, UNIQUE_FILL_ALPHA);
      const uniqueGround = compositeOver(brand, UNIQUE_FILL_ALPHA, bg);
      const sparseFill = fill(45);
      const backgroundFill = fill(210);
      const partialFill = fill(90);
      const sizeFill = dark ? shiftLightness(bg, 8) : shiftLightness(bg, -6);
      return {
        uniqueBadgeBackground: uniqueFill,
        /* `uniqueBadgeBackground` is the brand at 15% alpha, so its literal value is never what
           the eye sees. The text is fitted against the fill COMPOSITED over `bg`: fitted against
           `bg` alone it would sit at 4.35:1 on the real fill. */
        uniqueBadgeText: readableOn(
          fitLightness(baseH, badgeSat, recipe.badgeTextTarget, [uniqueGround]),
          uniqueGround
        ),
        sparseBadgeBackground: sparseFill,
        sparseBadgeText: text(45, sparseFill),
        backgroundBadgeBackground: backgroundFill,
        backgroundBadgeText: text(210, backgroundFill),
        partialBadgeBackground: partialFill,
        partialBadgeText: text(90, partialFill),
        sizeBadgeBackground: sizeFill,
        sizeBadgeText: readableOn(
          fitToContrast(fgSecondary, recipe.badgeTextTarget, [sizeFill]),
          sizeFill
        )
      };
    })()
  };
}
