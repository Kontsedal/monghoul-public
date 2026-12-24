import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

describe('themes router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('themes');
  });

  afterEach(() => app.cleanup());

  const sampleConfig = { primary: '#000', secondary: '#fff', background: '#eee' };

  describe('getAll', () => {
    it('returns built-in themes initially', async () => {
      const result = await app.caller.themes.getAll();
      expect(result.length).toBeGreaterThan(0);
      expect(result.every((t) => t.isBuiltIn)).toBe(true);
    });
  });

  describe('create', () => {
    it('creates a custom theme', async () => {
      const theme = await app.caller.themes.create({
        id: 'custom-1',
        name: 'My Theme',
        config: sampleConfig
      });

      expect(theme.id).toBe('custom-1');
      expect(theme.name).toBe('My Theme');
      expect(theme.isBuiltIn).toBe(false);
    });

    it('appears in getAll after creation', async () => {
      const before = await app.caller.themes.getAll();
      const builtInCount = before.length;

      await app.caller.themes.create({
        id: 't1',
        name: 'Theme 1',
        config: sampleConfig
      });
      await app.caller.themes.create({
        id: 't2',
        name: 'Theme 2',
        config: { dark: true }
      });

      const all = await app.caller.themes.getAll();
      expect(all.length).toBe(builtInCount + 2);
    });
  });

  describe('themes model getById', () => {
    it('returns theme by id', async () => {
      await app.caller.themes.create({
        id: 'find-me',
        name: 'Find Me',
        config: sampleConfig
      });

      const theme = await app.mcpModels.themesModel.getById('find-me');
      expect(theme?.name).toBe('Find Me');
    });

    it('answers null for a non-existent id', async () => {
      expect(await app.mcpModels.themesModel.getById('non-existent')).toBeNull();
    });
  });

  describe('getActiveThemeId', () => {
    it('returns null when no active theme', async () => {
      const result = await app.caller.themes.getActiveThemeId();
      expect(result).toBeNull();
    });

    it('returns active theme id after setting', async () => {
      await app.caller.themes.create({
        id: 'active-1',
        name: 'Active',
        config: sampleConfig
      });
      await app.caller.themes.setActive('active-1');

      const result = await app.caller.themes.getActiveThemeId();
      expect(result).toBe('active-1');
    });
  });

  describe('getActive', () => {
    it('returns null when no active theme', async () => {
      const result = await app.caller.themes.getActive();
      expect(result).toBeNull();
    });

    it('returns the active theme', async () => {
      await app.caller.themes.create({
        id: 'active-theme',
        name: 'Active Theme',
        config: sampleConfig
      });
      await app.caller.themes.setActive('active-theme');

      const result = await app.caller.themes.getActive();
      expect(result).not.toBeNull();
      expect(result!.name).toBe('Active Theme');
    });

    it('returns null when active theme id points to deleted theme', async () => {
      await app.caller.themes.create({
        id: 'deleted-theme',
        name: 'Will Delete',
        config: sampleConfig
      });
      await app.caller.themes.setActive('deleted-theme');
      await app.caller.themes.delete('deleted-theme');

      const result = await app.caller.themes.getActive();
      expect(result).toBeNull();
    });
  });

  describe('setActive', () => {
    it('sets active theme', async () => {
      await app.caller.themes.create({
        id: 'set-active',
        name: 'Set Active',
        config: sampleConfig
      });

      const result = await app.caller.themes.setActive('set-active');
      expect(result.success).toBe(true);
    });

    it('clears active theme with null', async () => {
      await app.caller.themes.create({
        id: 'clear-active',
        name: 'Clear',
        config: sampleConfig
      });
      await app.caller.themes.setActive('clear-active');
      await app.caller.themes.setActive(null);

      const activeId = await app.caller.themes.getActiveThemeId();
      expect(activeId).toBeNull();
    });
  });

  /** The theme library's Undo: a conditional activation. */
  describe('setActiveIf', () => {
    const builtInId = 'monghoul-dark';

    it('activates the theme while the expected one is still active', async () => {
      await app.caller.themes.create({ id: 'custom-a', name: 'A', config: sampleConfig });
      await app.caller.themes.setActive('custom-a');

      const result = await app.caller.themes.setActiveIf({
        themeId: builtInId,
        expectedActiveId: 'custom-a'
      });

      expect(result.applied).toBe(true);
      expect(result.applied && result.theme.id).toBe(builtInId);
      expect(await app.caller.themes.getActiveThemeId()).toBe(builtInId);
    });

    it('changes nothing when another theme became active since', async () => {
      await app.caller.themes.create({ id: 'custom-a', name: 'A', config: sampleConfig });
      await app.caller.themes.create({ id: 'custom-b', name: 'B', config: sampleConfig });
      await app.caller.themes.setActive('custom-b');

      const result = await app.caller.themes.setActiveIf({
        themeId: builtInId,
        expectedActiveId: 'custom-a'
      });

      expect(result).toEqual({ applied: false, reason: 'changed' });
      expect(await app.caller.themes.getActiveThemeId()).toBe('custom-b');
    });

    it('does not bring back a deleted theme', async () => {
      await app.caller.themes.create({ id: 'custom-a', name: 'A', config: sampleConfig });
      await app.caller.themes.create({ id: 'custom-b', name: 'B', config: sampleConfig });
      await app.caller.themes.setActive('custom-b');
      await app.caller.themes.delete('custom-a');

      const result = await app.caller.themes.setActiveIf({
        themeId: 'custom-a',
        expectedActiveId: 'custom-b'
      });

      expect(result).toEqual({ applied: false, reason: 'missing' });
      expect(await app.caller.themes.getActiveThemeId()).toBe('custom-b');
    });

    it('runs after a plain activation sent before it, in order', async () => {
      await app.caller.themes.create({ id: 'custom-a', name: 'A', config: sampleConfig });
      await app.caller.themes.setActive('custom-a');

      const [, result] = await Promise.all([
        app.caller.themes.setActive('custom-a-other'),
        app.caller.themes.setActiveIf({ themeId: builtInId, expectedActiveId: 'custom-a' })
      ]);

      expect(result).toEqual({ applied: false, reason: 'changed' });
      expect(await app.caller.themes.getActiveThemeId()).toBe('custom-a-other');
    });
  });

  describe('update', () => {
    it('updates theme name', async () => {
      await app.caller.themes.create({
        id: 'update-name',
        name: 'Old Name',
        config: sampleConfig
      });

      await app.caller.themes.update({
        id: 'update-name',
        name: 'New Name'
      });

      const theme = await app.mcpModels.themesModel.getById('update-name');
      expect(theme?.name).toBe('New Name');
    });

    it('updates theme config', async () => {
      await app.caller.themes.create({
        id: 'update-config',
        name: 'Config',
        config: sampleConfig
      });

      const newConfig = { primary: '#111', accent: '#f00' };
      await app.caller.themes.update({
        id: 'update-config',
        config: newConfig
      });

      const theme = await app.mcpModels.themesModel.getById('update-config');
      expect(theme?.config).toEqual(newConfig);
    });

    it('throws when updating built-in theme', async () => {
      const error = await rejection(
        app.caller.themes.update({ id: 'monghoul-dark', name: 'Modified' })
      );
      expect(error.message).toMatch(/built-in/i);
    });
  });

  describe('delete', () => {
    it('deletes a custom theme', async () => {
      await app.caller.themes.create({
        id: 'delete-me',
        name: 'Delete Me',
        config: sampleConfig
      });

      const result = await app.caller.themes.delete('delete-me');
      expect(result.success).toBe(true);

      expect(await app.mcpModels.themesModel.getById('delete-me')).toBeNull();
    });

    it('throws when deleting built-in theme', async () => {
      const error = await rejection(app.caller.themes.delete('monghoul-dark'));
      expect(error.message).toMatch(/built-in/i);
    });

    it('throws when deleting non-existent theme', async () => {
      const error = await rejection(app.caller.themes.delete('non-existent'));
      expect(error.message).toMatch(/not found/i);
    });
  });
});
