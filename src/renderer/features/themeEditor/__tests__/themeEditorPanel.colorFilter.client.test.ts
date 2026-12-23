/**
 * The refine step's colour filter: the search over the 49 colour fields, the fields a session
 * changed, and the picker's recently used row.
 */
import {
  colorFieldLabel,
  matchesColorQuery,
  modifiedColors,
  NO_MODIFIED_COLORS
} from '@renderer/features/themeEditor/themeEditorPanel.colorFilter';
import {
  createRecentColors,
  RECENT_COLORS_LIMIT,
  withRecentColor
} from '@renderer/features/themeEditor/themeEditorPanel.recent';
import type { ThemeConfig } from '@renderer/theme/types';
import { describe, expect, it } from 'vitest';

const BASE = {
  id: 'custom-a',
  name: 'A',
  isBuiltIn: false,
  colors: {
    primary: '#2cba7a',
    secondary: '#259d67',
    background: '#18181c',
    foreground: '#e1e4e8',
    mongoTypes: { string: '#aaaaaa', number: '#bbbbbb' }
  }
} as unknown as ThemeConfig;

const withColors = (colors: Record<string, unknown>): ThemeConfig =>
  ({ ...BASE, colors: { ...BASE.colors, ...colors } }) as unknown as ThemeConfig;

describe('colorFieldLabel', () => {
  it('splits a camelCase token name the way the field shows it', () => {
    expect(colorFieldLabel('foregroundSecondary')).toBe('Foreground Secondary');
    expect(colorFieldLabel('primary')).toBe('Primary');
  });
});

describe('matchesColorQuery', () => {
  const field = { key: 'foregroundSecondary', label: 'Foreground Secondary', value: '#A1B2C3' };

  it('matches every field for an empty or blank search', () => {
    expect(matchesColorQuery('', field)).toBe(true);
    expect(matchesColorQuery('   ', field)).toBe(true);
  });

  it('matches the token name, the shown label and the hex, without case', () => {
    expect(matchesColorQuery('foregroundsec', field)).toBe(true);
    expect(matchesColorQuery('ground sec', field)).toBe(true);
    expect(matchesColorQuery('#a1b2', field)).toBe(true);
    expect(matchesColorQuery('border', field)).toBe(false);
  });
});

describe('matchesColorQuery — a colour in another form', () => {
  const field = (value: string) => ({ key: 'primary', label: 'Primary', value });

  it('finds a field by its colour whatever form the search and the field use', () => {
    expect(matchesColorQuery('#abc', field('#AABBCC'))).toBe(true);
    expect(matchesColorQuery('#AABBCC', field('#abc'))).toBe(true);
    expect(matchesColorQuery('rgb(170, 187, 204)', field('#aabbcc'))).toBe(true);
    expect(matchesColorQuery('#aabbccff', field('rgba(170, 187, 204, 1)'))).toBe(true);
    expect(matchesColorQuery('white', field('#ffffff'))).toBe(true);
  });

  it('does not match a different colour, or the same colour at another alpha', () => {
    expect(matchesColorQuery('#abd', field('#aabbcc'))).toBe(false);
    expect(matchesColorQuery('#aabbcc80', field('#aabbcc'))).toBe(false);
  });
});

describe('modifiedColors', () => {
  it('is empty with no session or no draft', () => {
    expect(modifiedColors(null, BASE)).toBe(NO_MODIFIED_COLORS);
    expect(modifiedColors(BASE, null)).toBe(NO_MODIFIED_COLORS);
  });

  it('is empty for an unchanged draft, and a hex in another case is not a change', () => {
    expect(modifiedColors(BASE, withColors({ primary: '#2CBA7A' }))).toBe(NO_MODIFIED_COLORS);
  });

  it('counts one colour in another form as unchanged', () => {
    const draft = withColors({ primary: 'rgb(44, 186, 122)', background: '#18181cff' });
    expect(modifiedColors(BASE, draft)).toBe(NO_MODIFIED_COLORS);
  });

  it('names the root tokens and the types the draft changed', () => {
    const draft = withColors({
      primary: '#ff0000',
      border: '#333333',
      mongoTypes: { string: '#aaaaaa', number: '#cccccc' }
    });
    const modified = modifiedColors(BASE, draft);

    expect([...modified.colors].sort()).toEqual(['border', 'primary']);
    expect([...modified.types]).toEqual(['number']);
  });
});

describe('the recently used colours', () => {
  it('puts a colour in front, once, lower-case', () => {
    expect(withRecentColor(['#111111', '#222222'], '#222222')).toEqual(['#222222', '#111111']);
    expect(withRecentColor([], '#ABCDEF')).toEqual(['#abcdef']);
  });

  it('holds at most the limit and drops the oldest', () => {
    let list: string[] = [];
    for (let i = 0; i < RECENT_COLORS_LIMIT + 2; i++) {
      list = withRecentColor(list, `#00000${i}`);
    }
    expect(list).toHaveLength(RECENT_COLORS_LIMIT);
    expect(list[0]).toBe(`#00000${RECENT_COLORS_LIMIT + 1}`);
    expect(list).not.toContain('#000000');
  });

  it('ignores a value that is not a six-digit hex', () => {
    expect(withRecentColor(['#111111'], 'red')).toEqual(['#111111']);
    expect(withRecentColor(['#111111'], '#fff')).toEqual(['#111111']);
  });

  it('keeps the same list when the colour is already in front', () => {
    const recent = createRecentColors();
    recent.handleColorUsed('#123456');
    const first = recent.recentColors.peek();
    recent.handleColorUsed('#123456');
    expect(recent.recentColors.peek()).toBe(first);
    recent.handleColorUsed('#654321');
    expect(recent.recentColors.peek()).toEqual(['#654321', '#123456']);
  });
});
