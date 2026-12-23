/**
 * The live paint: what the app wears now, and what to put back. An applied theme, a refine draft
 * and the New theme form's seed all claim it; the rules for who wins live here, the state decisions
 * in the controller. No signals: the controller's reset effect reads `deps.theme.current()`, and a
 * reactive baseline would re-trigger it on every paint and wipe the draft.
 *
 * A paint has two halves, document first: `applyThemeToDocument` writes the CSS variables
 * synchronously, and `previewTheme` writes `ThemeProvider.currentTheme`, which Monaco reads. A
 * revert that does only the first leaves the editor in the old theme.
 *
 * `paintSeed` keeps the baseline theme's id and name: a preview is colours, not an identity, so the
 * gallery's checkmark stays on the applied theme. `takeDownSeed` reverts only while a seed paint is
 * up, or an Apply that unticks the box would revert to the theme before the apply.
 */

import { buildThemeFromSeed, type ThemeSeed } from '@renderer/theme/generate';
import { applyThemeToDocument, validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@renderer/theme/types';

/** The slice of `ctx.deps.theme` a paint needs, typed structurally like `ThemeIo`. */
export interface ThemePaintDeps {
  previewTheme(theme: ThemeConfig | null): void;
}

export interface ThemePainter {
  /** The theme to go back to: active at open time, or whatever Apply or Save left behind. */
  baseline(): ThemeConfig;
  setBaseline(theme: ThemeConfig): void;
  /** Paint a theme on the app, both halves, document first. */
  paint(theme: ThemeConfig): void;
  /** Put the baseline back in both places a theme lives, and end preview mode. */
  revert(): void;
  /** Paint the New theme form's seed, under the baseline's identity. */
  paintSeed(seed: ThemeSeed): void;
  /** End a seed paint. Does nothing when none is up. */
  takeDownSeed(): void;
  /** Something else owns the paint now (a refine session, an apply). Forget the seed. */
  releaseSeed(): void;
}

export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

/**
 * `seed` is the theme active when the painter is made. It is dead in practice: the panel
 * re-baselines on every open, and nothing can paint before the first one.
 */
export function createThemePainter(deps: ThemePaintDeps, seed: ThemeConfig): ThemePainter {
  let baseline = seed;
  /** Whether the New theme form's seed is on the app right now. */
  let seedPainted = false;

  const paint = (theme: ThemeConfig): void => {
    applyThemeToDocument(theme);
    deps.previewTheme(theme);
  };

  const revert = (): void => {
    seedPainted = false;
    applyThemeToDocument(baseline);
    deps.previewTheme(baseline);
    /*
     * `previewTheme(null)` restores nothing by itself. It clears the suppression flag, and the
     * provider's auto-apply effect cannot re-run on its own here: it compares against
     * `currentThemeJSONRef`, which `previewTheme` never moves.
     */
    deps.previewTheme(null);
  };

  return {
    baseline: () => baseline,
    setBaseline: (theme) => {
      baseline = theme;
    },
    paint,
    revert,
    paintSeed: (seed) => {
      const theme = buildThemeFromSeed(seed, baseline);
      seedPainted = true;
      // `validateTheme` here as well as in Generate, so the preview shows what Generate builds.
      paint(validateTheme(deepClone({ ...theme, id: baseline.id, name: baseline.name })));
    },
    takeDownSeed: () => {
      if (!seedPainted) return;
      revert();
    },
    releaseSeed: () => {
      seedPainted = false;
    }
  };
}
