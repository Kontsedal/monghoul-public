import { DEFAULT_THEME_VALUES } from '@renderer/theme/defaults';
import { themeToCSSVariables, validateTheme } from '@renderer/theme/resolver';
import type { ThemeConfig } from '@shared/theme/types';
import { COLOR_GROUPS } from '@shared/theme/types';
import { describe, expect, it } from 'vitest';

/**
 * `--color-highlight`: the token search matches are drawn in.
 *
 * `warning` means something is wrong, and `primary` is also what a SELECTED row is drawn in, so a
 * match drawn in it is nearly invisible inside a selected row. The sidebar, the command palette,
 * the logs modal and the result viewer's table and tree all mark matches in this one token.
 *
 * What this file pins is the migration property, which is the part that could silently break a
 * user's stored theme: the token must not change any existing theme's appearance. The resolver
 * therefore falls back to the theme's OWN `warning` before the global default, and the first two
 * cases are what keep that true.
 */

/** A theme with no `highlight` — every built-in and every stored custom theme, before today. */
function themeWithoutHighlight(warning: string): ThemeConfig {
  return {
    ...DEFAULT_THEME_VALUES,
    id: 'no-highlight',
    name: 'No highlight',
    colors: { ...DEFAULT_THEME_VALUES.colors, warning, highlight: undefined }
  };
}

describe('the highlight token', () => {
  it('falls back to the theme’s OWN warning, not to the global default', () => {
    // The distinction matters: a theme with a red-shifted warning must not suddenly draw its
    // matches in the default gold, which is what a `defaults.colors.warning` fallback alone
    // would have done.
    const vars = themeToCSSVariables(themeWithoutHighlight('#ff0055'));

    expect(vars['--color-highlight']).toBe(vars['--color-warning']);
    expect(vars['--color-highlight']).toBe('#ff0055');
    expect(vars['--color-highlight']).not.toBe(DEFAULT_THEME_VALUES.colors.warning);
  });

  it('is honoured when a theme sets it, and then no longer tracks warning', () => {
    const theme: ThemeConfig = {
      ...DEFAULT_THEME_VALUES,
      id: 'custom',
      name: 'Custom',
      colors: { ...DEFAULT_THEME_VALUES.colors, warning: '#ff0055', highlight: '#00ccff' }
    };

    const vars = themeToCSSVariables(theme);

    expect(vars['--color-highlight']).not.toBe(vars['--color-warning']);
  });

  it('is never the same token as selection — that is the whole point', () => {
    // A match inside a selected row has to stay readable, so the two must resolve independently.
    // Equal VALUES would be a theme's choice; the same variable would be the bug being fixed.
    const vars = themeToCSSVariables(DEFAULT_THEME_VALUES);

    expect(vars['--color-highlight']).toBeDefined();
    expect(vars['--color-selection']).toBeDefined();
    expect(vars['--color-highlight']).not.toBe(vars['--color-selection']);
  });

  it('survives validateTheme, so a stored theme keeps the value round-trip', () => {
    const validated = validateTheme({
      id: 'roundtrip',
      name: 'Round trip',
      colors: { ...DEFAULT_THEME_VALUES.colors, highlight: '#00ccff' }
    });

    expect(validated.colors.highlight).toBe('#00ccff');
  });

  it('is editable — it appears in the theme editor’s Interaction group', () => {
    // A token nobody can reach from the UI is a token that will drift out of themes. The editor
    // renders one swatch per key in COLOR_GROUPS, so membership is the whole wiring.
    const interaction = COLOR_GROUPS.find((group) => group.id === 'interaction');

    expect(interaction?.keys).toContain('highlight');
  });
});
