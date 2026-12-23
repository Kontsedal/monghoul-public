import type { Heat, Tone } from '@renderer/results/views/explainView/planModel/planColor';
import type React from 'react';

/** The plan's ground, as `planGridCells.tsx` names it; a cycle forbids the import. */
const GROUND = 'var(--plan-ground, var(--color-background))';

/**
 * The plan view's colour roles as theme tokens: `planColor.ts` picks a role, and this file picks
 * the token for each. The plan section sets the variables, and a row the filter does not match
 * resets them, so the filter turns the roles off with no other code.
 *
 * - Heat: three true neutrals of the theme (the text colour over the ground at the shares
 *   `heatMixOf` picks), no hue. The error colour is not used, so amber is the view's one alarm
 *   colour. `planHeatContrast.client.test.ts` holds, in every built-in theme on both grounds: quiet 1.1:1
 *   from the ground, warm 1.5:1 from quiet (2:1 where the text allows), the text 4.5:1 on both, the
 *   top level 3:1 from warm, and its label 4.5:1 on it. A bar's finding is an amber mark on a small
 *   chip of the ground; a hot step's own number is semibold.
 * - Bad is the warning token, good the success token. Bad, good and the table name are mixed 15%
 *   toward the text colour to hold 4.5:1 in the light themes.
 * - Identifiers use the result viewer's syntax colours: the JSON key for a table or collection, the
 *   JSON boolean for an index, else the secondary text.
 */
/**
 * A heat level: the text colour at a share over the ground. The share is a variable the plan
 * section sets from the theme (`heatMixOf`); the default suits a dark theme.
 */
const LEVEL = (share: string, fallback: number) =>
  `color-mix(in srgb, var(--color-foreground) var(${share}, ${fallback}%), ${GROUND})`;

/**
 * The defaults of the neutral heat levels, in % of the text colour over the ground: no hue is
 * mixed in. A light theme needs more text in warm than a dark
 * one for the same step, and a dark theme with a soft text colour (Nord) needs less to keep its
 * label at 4.5:1, so `heatMixOf` picks the shares for the theme on screen.
 */
const HEAT_MIX = {
  quietText: 8,
  quiet2Text: 7,
  warmText: 24,
  hotText: 72
} as const;

type Rgb = readonly [number, number, number];
const rgbOf = (hex: string): Rgb => {
  const h = hex.replace('#', '').slice(0, 6);
  return [0, 2, 4].map((i) => Number.parseInt(h.slice(i, i + 2), 16)) as unknown as Rgb;
};
const mixOf = (a: Rgb, b: Rgb, p: number): Rgb =>
  [0, 1, 2].map((i) => (a[i] ?? 0) * p + (b[i] ?? 0) * (1 - p)) as unknown as Rgb;
const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lumOf = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratioOf = (a: Rgb, b: Rgb) => {
  const [x, y] = [lumOf(a), lumOf(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

/**
 * The shares of the neutral levels for a theme, on both
 * grounds a plan sits on: quiet the least text that stands 1.1:1 from the ground, the depth's
 * second quiet one step under it while it holds, warm the least that stands 2:1 from quiet while
 * the text holds 4.5:1 on it (1.5:1 when no share gives both), and the top level the least from
 * 60% that stands 3:1 from warm with the ground colour at 4.5:1 on it. `planHeatContrast.client.test.ts`
 * checks every built-in theme.
 */
export function heatMixOf(colors: {
  foreground: string;
  background: string;
  backgroundSecondary?: string;
}): { quietText: number; quiet2Text: number; warmText: number; hotText: number } {
  const fg = rgbOf(colors.foreground);
  const grounds = [colors.background, colors.backgroundSecondary ?? colors.background].map(rgbOf);
  const at = (share: number) => grounds.map((g) => mixOf(fg, g, share / 100));
  const holds = (test: (level: Rgb, ground: Rgb, i: number) => boolean, share: number) =>
    at(share).every((level, i) => test(level, grounds[i] as Rgb, i));
  let quietText = 4;
  while (quietText < 20 && !holds((l, g) => ratioOf(l, g) >= 1.1, quietText)) quietText += 1;
  const quiet2Text = holds((l, g) => ratioOf(l, g) >= 1.1, quietText - 1)
    ? quietText - 1
    : quietText;
  const quiet = at(quietText);
  const warmFrom = (step: number) => {
    let share = quietText + 6;
    while (
      share < 50 &&
      !holds((l, _g, i) => ratioOf(l, quiet[i] as Rgb) >= step && ratioOf(fg, l) >= 4.5, share)
    ) {
      share += 1;
    }
    return share < 50 ? share : undefined;
  };
  const warmText = warmFrom(2) ?? warmFrom(1.5) ?? 50;
  const warm = at(warmText);
  let hotText = 60;
  while (
    hotText < 95 &&
    !holds((l, g, i) => ratioOf(l, warm[i] as Rgb) >= 3 && ratioOf(l, g) >= 4.5, hotText)
  ) {
    hotText += 1;
  }
  return { quietText, quiet2Text, warmText, hotText };
}

export const ROLE_TOKENS = {
  cool: LEVEL('--plan-quiet-share', HEAT_MIX.quietText),
  cool2: LEVEL('--plan-quiet2-share', HEAT_MIX.quiet2Text),
  warm: LEVEL('--plan-warm-share', HEAT_MIX.warmText),
  hot: LEVEL('--plan-hot-share', HEAT_MIX.hotText),
  /** The label on the top fill: the plan's ground colour. */
  hotLabel: GROUND,
  hotText: 'var(--color-foreground)',
  bad: 'color-mix(in srgb, var(--color-warning) 85%, var(--color-foreground))',
  good: 'color-mix(in srgb, var(--color-success) 85%, var(--color-foreground))',
  relation:
    'color-mix(in srgb, var(--color-section-resultViewer-jsonKeyColor, var(--color-foreground-secondary)) 85%, var(--color-foreground))',
  index: 'var(--color-section-resultViewer-jsonBooleanColor, var(--color-foreground-secondary))'
} as const;

/** The roles as variables on the plan section; the legend, outside it, reads `ROLE_TOKENS`. */
export const PLAN_ROLE_VARS = {
  // The theme's text tokens as the section has them, so a row sets its own text tokens from these
  // and never from the tokens it sets (`planRowStyles.tsx`).
  '--plan-fg': 'var(--color-foreground)',
  '--plan-fg-2': 'var(--color-foreground-secondary)',
  '--plan-fg-3': 'var(--color-foreground-tertiary)',
  '--plan-cool': ROLE_TOKENS.cool,
  '--plan-cool-2': ROLE_TOKENS.cool2,
  '--plan-hot': ROLE_TOKENS.hot,
  '--plan-hot-label': ROLE_TOKENS.hotLabel,
  '--plan-warm': ROLE_TOKENS.warm,
  '--plan-hot-text': ROLE_TOKENS.hotText,
  '--plan-bad': ROLE_TOKENS.bad,
  '--plan-good': ROLE_TOKENS.good,
  '--plan-relation': ROLE_TOKENS.relation,
  '--plan-index': ROLE_TOKENS.index
} as React.CSSProperties;

/** The roles of a row the filter does not match, or of a row on a match's path: none. */
export const PLAN_ROLES_OFF = {
  '--plan-cool': 'var(--color-foreground-tertiary)',
  '--plan-hot': 'var(--color-foreground-tertiary)',
  '--plan-warm': 'var(--color-foreground-tertiary)',
  '--plan-hot-text': 'var(--color-foreground)',
  '--plan-bad': 'var(--color-foreground)',
  '--plan-good': 'var(--color-foreground)',
  '--plan-relation': 'var(--color-foreground-secondary)',
  '--plan-index': 'var(--color-foreground-secondary)'
} as React.CSSProperties;

/**
 * A Time view bar's fill by its heat: the own part, from `ownFrom`%,
 * in its level, and the part over the steps under it quiet, so the eye reads own time by fill. A
 * quiet bar, or a bar whose own part is empty, is quiet whole, in the tone of its depth.
 */
export function heatBarBackground(
  heat: Heat,
  ownFrom: number,
  depth: number,
  ownTo = 100,
  quietFill?: string
): string {
  const quiet = quietFill ?? (depth % 2 === 0 ? 'var(--plan-cool)' : 'var(--plan-cool-2)');
  if (heat === 'cool' || ownFrom >= ownTo) return quiet;
  // The own part ends before the markers of steps that never ran.
  if (ownTo >= 100) {
    return `linear-gradient(to right, ${quiet} ${ownFrom}%, var(--plan-${heat}) ${ownFrom}%)`;
  }
  return `linear-gradient(to right, ${quiet} ${ownFrom}%, var(--plan-${heat}) ${ownFrom}%, var(--plan-${heat}) ${ownTo}%, ${quiet} ${ownTo}%)`;
}

/** The colour of a Time view label: the hot label on a hot fill, else the text colour. */
export function heatLabelColor(heat: Heat, onOwnPart: boolean): string {
  return heat === 'hot' && onOwnPart ? 'var(--plan-hot-label)' : 'var(--color-foreground)';
}

/** The fill of a share bar by its heat. A row the filter does not match sets `--plan-bar`. */
export const HEAT_FILL: Record<Heat, string> = {
  cool: 'var(--plan-bar, var(--plan-cool))',
  warm: 'var(--plan-bar, var(--plan-warm))',
  hot: 'var(--plan-bar, var(--plan-hot))'
};

/** The text colour of a role. */
export const TONE_TEXT: Record<Tone, string> = {
  bad: 'var(--plan-bad)',
  good: 'var(--plan-good)'
};

/** A hot step's own number: semibold in the text colour, no colour of state. */
export const HOT_TEXT = { color: 'var(--plan-hot-text)', fontWeight: 600 } as const;

/**
 * The roles on a selected row's ground: the tones move further toward the text colour,
 * so they keep 4.5:1 on the selection in every built-in theme.
 */
export const PLAN_ROLES_SELECTED = {
  '--plan-hot-text': 'var(--color-foreground)',
  '--plan-bad': 'color-mix(in srgb, var(--color-warning) 60%, var(--color-foreground))',
  '--plan-good': 'color-mix(in srgb, var(--color-success) 60%, var(--color-foreground))'
} as React.CSSProperties;
