/**
 * Move the app's active theme, headlessly.
 *
 * The chart derives its palette from `deps.theme.current()`, so there is a real seam to push on
 * and no environment to fake: the integration runner is `node`, because happy-dom breaks the SSE
 * stream (see `harness.ts`).
 *
 * `publishCurrentTheme` is the same function `ServiceBridge` calls whenever the active or
 * previewed theme changes, so this is the app's own path rather than a test-only door, and
 * because it sets a signal the wizards' `previewOption` reads, a case that changes the theme
 * does not have to nudge the form to make the option re-derive.
 */
import { publishCurrentTheme } from '@renderer/platform/services';
import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import type { ThemeColors } from '@shared/theme/types';

/** Publish the default (dark) theme with `colors` merged over it. */
export function setThemeColors(colors: Partial<ThemeColors>): void {
  publishCurrentTheme({
    ...DEFAULT_THEME_VALUES,
    colors: { ...DEFAULT_THEME_VALUES.colors, ...colors }
  });
}

/** Back to the palette every case that does not care about colour runs under. */
export function resetTheme(): void {
  publishCurrentTheme(DEFAULT_THEME_VALUES);
}
