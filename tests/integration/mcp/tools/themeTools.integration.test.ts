import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The theme tools an assistant drives, over a real MCP client and the real `ThemesModel`.
 *
 * Worth doing end to end rather than against a stubbed model: every one of these tools writes a
 * theme CONFIG — a nested blob the renderer later has to apply — and the interesting failures
 * are about what ends up in that blob (a merge that drops a branch, a built-in that was
 * supposed to be untouchable) rather than about whether the tool returned some text.
 */
describe('MCP theme tools', () => {
  let app: TestApp;
  let mcp: Client;

  beforeEach(async () => {
    app = await createTestApp('mcp-theme-tools');
    // Destructive tools are gated by default (2026-08-24), so an ungated harness is a deliberate
    // choice: this file drives the TOOLS, and a hold window here is a 55s wait for a human who is
    // not there. `approvalFlow.integration.test.ts` owns the gate itself.
    await app.caller.mcp.updateSettings({
      toolPolicy: { workspace: 'allow', appDelete: 'allow', database: 'allow' }
    });
    mcp = await app.connectMCP();
  });

  afterEach(() => app.cleanup());

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = (await mcp.callTool({ name, arguments: args })) as {
      content: Array<{ text?: string }>;
      isError?: boolean;
    };
    return { text: result.content[0]?.text ?? '', isError: result.isError === true };
  }

  async function json<T = any>(name: string, args: Record<string, unknown> = {}): Promise<T> {
    const { text, isError } = await call(name, args);
    if (isError) throw new Error(`Tool ${name} refused: ${text}`);
    return JSON.parse(text);
  }

  const PALETTE = { brand: '#00D474', background: '#101014', foreground: '#e1e4e8' };

  /**
   * Create a theme and hand back the config that landed, read BY ID.
   *
   * Not through `theme_get`: `theme_create` does not apply what it makes. It is `write`, so nothing
   * prompts first, and a call asked to make a theme EXIST must not repaint the whole app.
   */
  async function created(args: Record<string, unknown>) {
    const { text, isError } = await call('theme_create', args);
    expect(isError).toBe(false);
    const id = /\(id: (custom-[a-z0-9]+)\)/.exec(text)?.[1];
    expect(id).toBeString();
    const theme = await app.mcpModels.themesModel.getById(id as string);
    expect(theme).toBeDefined();
    return { id: id as string, text, config: (theme as { config: any }).config };
  }

  // Reading

  describe('theme_list', () => {
    it('lists the built-in themes, flagged as built-in', async () => {
      const themes = await json('theme_list');

      expect(themes.length).toBeGreaterThan(3);
      expect(themes.every((t: { isBuiltIn: boolean }) => t.isBuiltIn)).toBe(true);
      expect(themes.map((t: { id: string }) => t.id)).toContain('monghoul-dark');
      // The summary is deliberately thin — no config blob.
      expect(Object.keys(themes[0]).sort()).toEqual(['id', 'isBuiltIn', 'name']);
    });

    it('lists a custom theme alongside them', async () => {
      await call('theme_create', { name: 'Mine', palette: PALETTE });

      const themes = await json('theme_list');
      const mine = themes.find((t: { name: string }) => t.name === 'Mine');
      expect(mine).toBeDefined();
      expect(mine.isBuiltIn).toBe(false);
    });
  });

  describe('theme_get', () => {
    it('says so when nothing has been activated', async () => {
      const { text } = await call('theme_get');
      expect(text).toBe('No active theme (using default)');
    });

    it('returns the full config once a theme is active', async () => {
      await call('theme_activate', { themeId: 'monghoul-dark' });

      const theme = await json('theme_get');
      expect(theme.id).toBe('monghoul-dark');
      expect(theme.isBuiltIn).toBe(true);
      expect(theme.config.colors).toBeDefined();
    });
  });

  describe('theme_schema_get', () => {
    it('documents the three-layer cascade and every group a theme can carry', async () => {
      const schema = await json('theme_schema_get');

      expect(schema.description).toContain('Palette');
      expect(Object.keys(schema.structure)).toEqual(
        expect.arrayContaining(['id', 'name', 'isBuiltIn', 'version', 'palette', 'colors'])
      );
      expect(schema.structure.palette.fields.brand).toContain('required');
    });

    it('lists the palette words the theme editor writes, with their values', async () => {
      const { fields } = (await json('theme_schema_get')).structure.palette;

      expect(Object.keys(fields)).toEqual(
        expect.arrayContaining(['style', 'harmony', 'accent', 'temperature', 'highContrast'])
      );
      expect(fields.style).toContain('"mono"');
      expect(fields.harmony).toContain('"complementary"');
      expect(fields.temperature).toContain('"neutral"');
    });
  });

  // Activating

  describe('theme_activate', () => {
    it('activates a theme and reports which one', async () => {
      const { text } = await call('theme_activate', { themeId: 'monghoul-dark' });

      expect(text).toContain('monghoul-dark');
      expect(await app.caller.themes.getActiveThemeId()).toBe('monghoul-dark');
    });

    it('resets to the default when given null', async () => {
      await call('theme_activate', { themeId: 'monghoul-dark' });

      const { text } = await call('theme_activate', { themeId: null });

      expect(text).toBe('Theme reset to default');
      expect(await app.caller.themes.getActiveThemeId()).toBeNull();
    });

    /**
     * An unknown id is refused, and the refusal names the way out. Stored and reported as
     * activated, it would leave `theme_get` answering `null` with no way back: the only reader of
     * the previous choice would be the value just overwritten.
     */
    it('refuses a theme id that does not exist, and leaves the active one alone', async () => {
      await call('theme_activate', { themeId: 'monghoul-dark' });

      const { text, isError } = await call('theme_activate', { themeId: 'no-such-theme' });

      expect(isError).toBe(true);
      expect(text).toContain('No theme with id "no-such-theme"');
      expect(text).toContain('theme_list');
      expect(await app.caller.themes.getActiveThemeId()).toBe('monghoul-dark');
    });
  });

  // Creating

  describe('theme_create', () => {
    /**
     * Created, and NOT applied — the whole point of the 2026-08-27 change. A theme appearing in
     * the list is what was asked for; the app changing colour is a second thing nobody asked
     * for, and it cost somebody their colours when the scratch theme was deleted afterwards.
     */
    it('creates a theme from a palette alone, and leaves the active one alone', async () => {
      await call('theme_activate', { themeId: 'rose-pine' });

      const { text, config } = await created({ name: 'Palette Only', palette: PALETTE });

      expect(text).toContain('Palette Only');
      expect(text).toContain('NOT active');
      expect(await app.caller.themes.getActiveThemeId()).toBe('rose-pine');
      expect(config.palette).toEqual(PALETTE);
      expect(config.version).toBe(2);
      expect(config.isBuiltIn).toBe(false);
    });

    /** And it is still one call away, which is what makes not doing it automatically fine. */
    it('can be applied straight afterwards with theme_activate', async () => {
      const { id } = await created({ name: 'Applied', palette: PALETTE });

      await call('theme_activate', { themeId: id });

      expect(await app.caller.themes.getActiveThemeId()).toBe(id);
      expect((await json('theme_get')).name).toBe('Applied');
    });

    it('fills in default fonts and a monaco theme when they are not given', async () => {
      const { config } = await created({ name: 'Defaults', palette: PALETTE });

      expect(config.fonts.family).toContain('IBM Plex Sans');
      expect(config.fonts.sizes.base).toBe('14px');
      expect(config.monaco.source).toBe('custom');
      expect(config.monaco.custom.base).toBe('vs-dark');
    });

    it('takes the monaco editor background from the colours it was given', async () => {
      const { config } = await created({
        name: 'Tinted',
        colors: { background: '#001122', foreground: '#ffeedd' }
      });

      expect(config.monaco.custom.colors['editor.background']).toBe('#001122');
      expect(config.monaco.custom.colors['editor.foreground']).toBe('#ffeedd');
    });

    it('keeps chart colours and mongo type colours inside the colours group', async () => {
      const { config } = await created({
        name: 'Charted',
        palette: PALETTE,
        chartColors: ['#111111', '#222222'],
        mongoTypes: { string: '#abcdef' }
      });

      expect(config.colors.chartColors).toEqual(['#111111', '#222222']);
      expect(config.colors.mongoTypes).toEqual({ string: '#abcdef' });
    });

    it('lets explicit colours override the built-in starting point', async () => {
      const { config } = await created({ name: 'Override', colors: { primary: '#ff0000' } });

      expect(config.colors.primary).toBe('#ff0000');
      // The ones not named keep the tool's defaults. `#00A85C` until the 2026-09-10 retone, which
      // moved the brand to a solved saturation (`CORE_COLOR_DEFAULTS` in `themeTools.ts`) and left
      // this line behind.
      expect(config.colors.secondary).toBe('#259d67');
    });

    /**
     * The tool wrote its four defaults under a palette too, and an explicit colour beats a
     * derived one, so a palette never set the core colours. The renderer derives the ones the
     * tool leaves out (`validateTheme`).
     */
    it('stores only the core colours named beside a palette', async () => {
      const { config } = await created({
        name: 'Derived',
        palette: PALETTE,
        colors: { primary: '#ff0000' }
      });

      expect(config.colors).toEqual({ primary: '#ff0000' });
      expect(config.monaco.custom.colors).toEqual({});
    });

    /**
     * The palette schema names every word the theme editor writes. Zod strips every key an object
     * does not name, so a schema of the seed colours only would make every theme an AI client made
     * Balanced, standard contrast and brand-tinted, whatever it asked for.
     */
    it('keeps the palette words the theme editor writes', async () => {
      const words = {
        style: 'vibrant',
        harmony: 'triadic',
        accent: '#ff8800',
        temperature: 'warm',
        highContrast: true
      };

      const { config } = await created({ name: 'Worded', palette: { ...PALETTE, ...words } });

      expect(config.palette).toEqual({ ...PALETTE, ...words });
    });

    it('refuses a palette word the derivation does not know', async () => {
      const { isError } = await call('theme_create', {
        name: 'Neon',
        palette: { ...PALETTE, style: 'neon' }
      });

      expect(isError).toBe(true);
      expect((await json('theme_list')).find((t: any) => t.name === 'Neon')).toBeUndefined();
    });

    it('accepts explicit fonts and monaco blocks instead of the defaults', async () => {
      const { config } = await created({
        name: 'Custom Chrome',
        palette: PALETTE,
        fonts: { family: 'Comic Sans MS' },
        monaco: { source: 'builtin', builtin: 'vs' }
      });

      expect(config.fonts).toEqual({ family: 'Comic Sans MS' });
      expect(config.monaco).toEqual({ source: 'builtin', builtin: 'vs' });
    });
  });

  // Updating

  describe('theme_update', () => {
    /** Create a custom theme and hand back its id. Creating no longer activates it. */
    async function createCustom(args: Record<string, unknown> = {}): Promise<string> {
      return (await created({ name: 'Base', palette: PALETTE, ...args })).id;
    }

    /** The stored record, by id — `theme_update` does not touch what is active either. */
    const stored = async (id: string) =>
      (await app.mcpModels.themesModel.getById(id)) as { name: string; config: any };

    it('renames a theme without disturbing its config', async () => {
      const id = await createCustom();

      const { text } = await call('theme_update', { themeId: id, name: 'Renamed' });

      expect(text).toContain('updated successfully');
      const theme = await stored(id);
      expect(theme.name).toBe('Renamed');
      expect(theme.config.name).toBe('Renamed');
      expect(theme.config.palette).toEqual(PALETTE);
    });

    it('MERGES colours rather than replacing them', async () => {
      const id = await createCustom({ colors: { primary: '#111111', secondary: '#222222' } });

      await call('theme_update', { themeId: id, colors: { primary: '#999999' } });

      const theme = await stored(id);
      expect(theme.config.colors.primary).toBe('#999999');
      expect(theme.config.colors.secondary).toBe('#222222');
    });

    it('merges mongo type colours into the ones already there', async () => {
      const id = await createCustom({ mongoTypes: { string: '#aaaaaa', number: '#bbbbbb' } });

      await call('theme_update', { themeId: id, mongoTypes: { string: '#cccccc' } });

      const theme = await stored(id);
      expect(theme.config.colors.mongoTypes).toEqual({ string: '#cccccc', number: '#bbbbbb' });
    });

    it('merges the palette, the fonts and the monaco block the same way', async () => {
      const id = await createCustom();

      await call('theme_update', {
        themeId: id,
        palette: { brand: '#ff00ff' },
        fonts: { family: 'Iosevka' },
        monaco: { source: 'builtin' }
      });

      const theme = await stored(id);
      expect(theme.config.palette).toEqual({ ...PALETTE, brand: '#ff00ff' });
      // The default sizes survive a fonts update that only names the family.
      expect(theme.config.fonts.family).toBe('Iosevka');
      expect(theme.config.fonts.sizes.base).toBe('14px');
      expect(theme.config.monaco.source).toBe('builtin');
      expect(theme.config.monaco.custom.base).toBe('vs-dark');
    });

    it('turns the editor base light when a new palette has a light ground', async () => {
      const id = await createCustom();
      expect((await stored(id)).config.monaco.custom.base).toBe('vs-dark');

      const { isError } = await call('theme_update', {
        themeId: id,
        palette: { background: '#f7f7fb', foreground: '#1a1a2e' }
      });

      expect(isError).toBe(false);
      expect((await stored(id)).config.monaco.custom.base).toBe('vs');
    });

    it('turns high contrast on and off, which a map of strings refused', async () => {
      const id = await createCustom();

      const on = await call('theme_update', { themeId: id, palette: { highContrast: true } });
      expect(on.isError).toBe(false);
      expect((await stored(id)).config.palette).toEqual({ ...PALETTE, highContrast: true });

      await call('theme_update', { themeId: id, palette: { highContrast: false } });
      expect((await stored(id)).config.palette).toEqual(PALETTE);
    });

    it('refuses a theme that does not exist', async () => {
      const { text, isError } = await call('theme_update', { themeId: 'nope', name: 'x' });

      expect(isError).toBe(true);
      expect(text).toBe('Theme "nope" not found');
    });

    it('refuses to modify a built-in theme, as its description promises', async () => {
      const { text, isError } = await call('theme_update', {
        themeId: 'monghoul-dark',
        name: 'Hijacked'
      });

      expect(isError).toBe(true);
      expect(text).toContain('Cannot update built-in theme');
      expect((await json('theme_list')).find((t: any) => t.id === 'monghoul-dark').name).not.toBe(
        'Hijacked'
      );
    });
  });

  // Deleting

  describe('theme_delete', () => {
    it('deletes a custom theme', async () => {
      const { id } = await created({ name: 'Doomed', palette: PALETTE });

      const { text } = await call('theme_delete', { themeId: id });

      expect(text).toContain('deleted');
      expect((await json('theme_list')).find((t: any) => t.id === id)).toBeUndefined();
    });

    /**
     * CLEARED, not forced to `monghoul-dark`. Nothing records which theme was active before the
     * deleted one, so "no theme is set" is the honest answer — and the renderer already derives
     * from `prefers-color-scheme` and persists what it derives when it sees that. Forcing dark put
     * a light-mode user in the dark for deleting a theme they never chose to be on.
     */
    it('clears the active theme when the ACTIVE one is deleted', async () => {
      const { id } = await created({ name: 'Doomed', palette: PALETTE });
      await call('theme_activate', { themeId: id });

      await call('theme_delete', { themeId: id });

      expect(await app.caller.themes.getActiveThemeId()).toBeNull();
    });

    it('leaves the active theme alone when a different one is deleted', async () => {
      const { id: keeper } = await created({ name: 'Keeper', palette: PALETTE });
      const { id: doomed } = await created({ name: 'Doomed', palette: PALETTE });
      await call('theme_activate', { themeId: keeper });

      await call('theme_delete', { themeId: doomed });

      expect(await app.caller.themes.getActiveThemeId()).toBe(keeper);
    });

    it('refuses to delete a built-in theme', async () => {
      const { text, isError } = await call('theme_delete', { themeId: 'monghoul-dark' });

      expect(isError).toBe(true);
      expect(text).toContain('Cannot delete built-in theme');
      expect((await json('theme_list')).map((t: any) => t.id)).toContain('monghoul-dark');
    });
  });
});
