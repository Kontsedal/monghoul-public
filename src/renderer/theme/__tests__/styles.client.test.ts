import { HARMONY_OPTIONS, STYLE_OPTIONS, TEMPERATURE_OPTIONS } from '@renderer/theme/styles';
import { THEME_HARMONIES, THEME_STYLES, THEME_TEMPERATURES } from '@shared/theme/types';
import { describe, expect, it } from 'vitest';

/**
 * The New theme form's pickers and the lists the MCP theme tools validate against are one set of
 * values. The types tie each row to a known value, but not every value to a row, so a style added
 * to `THEME_STYLES` without a tile would be a palette word an AI client can set and the user
 * cannot see.
 */
describe('theme editor picker rows', () => {
  it('offer every style, harmony and temperature, in the shared order', () => {
    expect(STYLE_OPTIONS.map((option) => option.value)).toEqual([...THEME_STYLES]);
    expect(HARMONY_OPTIONS.map((option) => option.value)).toEqual([...THEME_HARMONIES]);
    expect(TEMPERATURE_OPTIONS.map((option) => option.value)).toEqual([...THEME_TEMPERATURES]);
  });
});
