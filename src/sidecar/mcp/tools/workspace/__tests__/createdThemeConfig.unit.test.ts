import { describe, expect, it } from 'bun:test';
import {
  createdThemeConfig,
  editorBaseOf,
  isDarkColorText,
  updatedThemeConfig
} from '@sidecar/mcp/tools/workspace/themeTools';

/**
 * The four core colours `theme_create` stores, and the editor colours beside them.
 *
 * An explicit colour beats the one a palette derives, so a tool that wrote `#2cba7a`,
 * `#259d67`, `#18181c` and `#e1e4e8` under every theme would never let "provide just a palette"
 * set primary, secondary, background or foreground. With a palette the tool writes only the
 * colours the caller names, and the renderer derives the rest (`validateTheme`, pinned in
 * `src/renderer/theme/__tests__/resolver.client.test.ts`).
 */

const PALETTE = { brand: '#7c3aed', background: '#f7f7fb', foreground: '#1a1a2e' };
const CORE = ['primary', 'secondary', 'background', 'foreground'] as const;

type StoredConfig = {
  palette?: Record<string, unknown>;
  colors: Record<string, unknown>;
  monaco: { custom: { base: string; colors: Record<string, unknown> } };
};

const build = (args: Parameters<typeof createdThemeConfig>[1]) =>
  createdThemeConfig('custom-test', args) as unknown as StoredConfig;

describe('theme_create core colors', () => {
  it('writes no core color for a palette alone, so all four are derived', () => {
    const config = build({ name: 'Palette', palette: PALETTE });

    expect(config.palette).toEqual(PALETTE);
    for (const key of CORE) expect(config.colors, key).not.toHaveProperty(key);
    expect(config.monaco.custom.colors).toEqual({});
  });

  it('writes only the color named beside a palette', () => {
    const config = build({ name: 'One', palette: PALETTE, colors: { primary: '#ff0000' } });

    expect(config.colors).toEqual({ primary: '#ff0000' });
    expect(config.monaco.custom.colors).toEqual({});
  });

  it('takes the editor background from a background named beside a palette', () => {
    const config = build({ name: 'Ground', palette: PALETTE, colors: { background: '#001122' } });

    expect(config.colors).toEqual({ background: '#001122' });
    expect(config.monaco.custom.colors).toEqual({ 'editor.background': '#001122' });
  });

  it('fills the unnamed core colors with its defaults when there is no palette', () => {
    const config = build({ name: 'Colors', colors: { primary: '#ff0000', background: '#001122' } });

    expect(config).not.toHaveProperty('palette');
    expect(config.colors).toEqual({
      primary: '#ff0000',
      secondary: '#259d67',
      background: '#001122',
      foreground: '#e1e4e8'
    });
    expect(config.monaco.custom.colors).toEqual({
      'editor.background': '#001122',
      'editor.foreground': '#e1e4e8'
    });
  });
});

describe('theme_create editor base', () => {
  // A fixed `vs-dark` base would open a light palette in the theme editor as dark.
  it('is light for a light palette', () => {
    expect(build({ name: 'Light', palette: PALETTE }).monaco.custom.base).toBe('vs');
  });

  it('is dark for a dark palette, and light for the same palette over a light background', () => {
    const dark = { ...PALETTE, background: '#18181c', foreground: '#e1e4e8' };
    expect(build({ name: 'Dark', palette: dark }).monaco.custom.base).toBe('vs-dark');
    const overLight = build({ name: 'Over', palette: dark, colors: { background: '#fafafa' } });
    expect(overLight.monaco.custom.base).toBe('vs');
  });

  it('follows a background named beside the palette, either way', () => {
    const config = build({ name: 'Ground', palette: PALETTE, colors: { background: '#001122' } });
    expect(config.monaco.custom.base).toBe('vs-dark');
    // The palette's own background is light, so a light override leaves the base light.
    const light = build({ name: 'Light', palette: PALETTE, colors: { background: '#ffffff' } });
    expect(light.monaco.custom.base).toBe('vs');
  });

  it('follows the background of a theme with no palette', () => {
    expect(build({ name: 'Colors', colors: { background: '#ffffff' } }).monaco.custom.base).toBe(
      'vs'
    );
    expect(build({ name: 'Default' }).monaco.custom.base).toBe('vs-dark');
  });
});

describe('isDarkColorText', () => {
  it('reads three, six and eight digit hex', () => {
    expect(isDarkColorText('#000')).toBe(true);
    expect(isDarkColorText('#fff')).toBe(false);
    expect(isDarkColorText('#f7f7fb')).toBe(false);
    expect(isDarkColorText('#18181cff')).toBe(true);
  });

  // `rgb(255, 255, 255)` is accepted and painted white, so the tool must not choose a dark editor
  // for it. It reads every form the renderer reads, by the same parser.
  it('reads rgb(), hsl() and the CSS named colours, without case', () => {
    expect(isDarkColorText('rgb(255, 255, 255)')).toBe(false);
    expect(isDarkColorText('rgba(250, 250, 250, 1)')).toBe(false);
    expect(isDarkColorText('hsl(0, 0%, 100%)')).toBe(false);
    expect(isDarkColorText('white')).toBe(false);
    expect(isDarkColorText('WhiteSmoke')).toBe(false);
    expect(isDarkColorText('midnightblue')).toBe(true);
  });

  it('counts a colour it cannot read as dark, a five-digit hex among them', () => {
    expect(isDarkColorText('#fffff')).toBe(true);
    expect(isDarkColorText('not a colour')).toBe(true);
    expect(isDarkColorText('')).toBe(true);
  });

  it('gives a light editor base to a background named in rgb()', () => {
    const config = build({ name: 'Rgb', colors: { background: 'rgb(255, 255, 255)' } });
    expect(config.monaco.custom.base).toBe('vs');
  });
});

describe('editorBaseOf', () => {
  it('is vs for a light ground, and vs-dark for a dark, unreadable or missing one', () => {
    expect(editorBaseOf('#ffffff')).toBe('vs');
    expect(editorBaseOf('#18181c')).toBe('vs-dark');
    expect(editorBaseOf('not a colour')).toBe('vs-dark');
    expect(editorBaseOf(undefined)).toBe('vs-dark');
    expect(editorBaseOf(12)).toBe('vs-dark');
  });
});

/**
 * `theme_update` must not keep the stored editor base when a new palette turns the ground light,
 * or the theme editor opens a light theme on a dark base. The update follows the ground as
 * `theme_create` does, and leaves the base alone when it should not touch it.
 */
describe('theme_update editor base', () => {
  const DARK = { brand: '#00D474', background: '#101014', foreground: '#e1e4e8' };
  const LIGHT = { background: '#f7f7fb', foreground: '#1a1a2e' };
  const stored = (patch: Record<string, unknown> = {}) =>
    createdThemeConfig('custom-test', { name: 'Base', palette: DARK, ...patch }) as Record<
      string,
      any
    >;
  const update = (existing: Record<string, any>, args: Parameters<typeof updatedThemeConfig>[1]) =>
    updatedThemeConfig(existing, args) as StoredConfig & Record<string, any>;

  it('turns the base light when the new palette has a light ground', () => {
    const existing = stored();
    expect(existing['monaco'].custom.base).toBe('vs-dark');
    const config = update(existing, { palette: LIGHT });
    expect(config.palette).toEqual({ ...DARK, ...LIGHT });
    expect(config.monaco.custom.base).toBe('vs');
  });

  it('turns it dark again for a dark ground, and keeps the rest of the custom block', () => {
    const light = update(stored(), { palette: LIGHT });
    const config = update(light, { palette: { background: '#0b0b0f' } });
    expect(config.monaco.custom.base).toBe('vs-dark');
    expect(config.monaco as unknown).toEqual({
      source: 'custom',
      custom: { base: 'vs-dark', inherit: true, rules: [], colors: {} }
    });
  });

  it('follows a background named in colors, which beats the palette', () => {
    expect(update(stored(), { colors: { background: '#ffffff' } }).monaco.custom.base).toBe('vs');
    const overLight = update(stored({ palette: { ...DARK, ...LIGHT } }), {
      colors: { background: '#001122' }
    });
    expect(overLight.monaco.custom.base).toBe('vs-dark');
  });

  it('keeps the stored base when the caller sends a monaco of its own', () => {
    const config = update(stored(), { palette: LIGHT, monaco: { source: 'custom' } });
    expect(config.monaco.custom.base).toBe('vs-dark');
    // The caller's own custom block is stored as sent, with no base added.
    const own = update(stored(), { palette: LIGHT, monaco: { custom: { inherit: false } } });
    expect(own.monaco.custom as unknown).toEqual({ inherit: false });
  });

  it('keeps a monaco block that is not custom, whatever the palette', () => {
    const existing = { ...stored(), monaco: { source: 'builtin', builtin: 'vs-dark' } };
    expect(update(existing, { palette: LIGHT }).monaco as unknown).toEqual({
      source: 'builtin',
      builtin: 'vs-dark'
    });
    const noMonaco = { ...stored() };
    delete noMonaco['monaco'];
    expect(update(noMonaco, { palette: LIGHT })).not.toHaveProperty('monaco');
  });

  it('keeps the base when no ground colour exists', () => {
    const existing = stored();
    delete existing['palette'];
    existing['colors'] = {};
    const config = update(existing, { name: 'Renamed', palette: { brand: '#ff0000' } });
    expect(config.monaco.custom.base).toBe('vs-dark');
  });

  it('keeps the base when the update names neither a palette nor a background', () => {
    // A theme made before the rule has a light ground on a dark base. A rename leaves it so.
    const old = stored({ palette: { ...DARK, ...LIGHT } });
    old['monaco'].custom.base = 'vs-dark';
    expect(update(old, { name: 'Renamed' }).monaco.custom.base).toBe('vs-dark');
    expect(update(old, { colors: { primary: '#ff0000' } }).monaco.custom.base).toBe('vs-dark');
    expect(update(old, { fonts: { family: 'Iosevka' } }).monaco.custom.base).toBe('vs-dark');
  });

  it('merges the other fields as it did', () => {
    const config = update(stored({ colors: { primary: '#111111', secondary: '#222222' } }), {
      name: 'Renamed',
      colors: { primary: '#999999' },
      mongoTypes: { string: '#cccccc' },
      fonts: { family: 'Iosevka' }
    });
    expect(config['name']).toBe('Renamed');
    expect(config.colors).toEqual({
      primary: '#999999',
      secondary: '#222222',
      mongoTypes: { string: '#cccccc' }
    });
    expect(config['fonts'].family).toBe('Iosevka');
    expect(config['fonts'].sizes.base).toBe('14px');
  });
});
