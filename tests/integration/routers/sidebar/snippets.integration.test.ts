import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { getDefaultSnippets } from '@shared/snippetDefaults';
import { rejection } from '@tests/helpers/rejection';
import { createTestApp, type TestApp } from '@tests/helpers/testApp';

/**
 * The snippets router is backed by a "virtual defaults" model: with an empty table `getAll`
 * synthesizes the built-in list, and the first write materializes those defaults into the DB
 * before applying itself (`SnippetsModel.materializeIfNeeded`). That lazy materialization is
 * the interesting seam — every write path has to cross it exactly once, and the ids handed
 * out by the virtual read have to still address the same rows afterwards.
 */
describe('snippets router', () => {
  let app: TestApp;

  beforeEach(async () => {
    app = await createTestApp('snippets');
  });

  afterEach(() => app.cleanup());

  const defaults = getDefaultSnippets();

  describe('getAll', () => {
    it('returns the built-in defaults when nothing has been persisted', async () => {
      const all = await app.caller.snippets.getAll();

      expect(all.length).toBe(defaults.length);
      expect(all.map((s) => s.id)).toEqual(defaults.map((s) => s.id));
    });

    it('returns rows ordered by their stored order once materialized', async () => {
      await app.caller.snippets.add({ name: 'Zed', description: '', code: 'db' });

      const all = await app.caller.snippets.getAll();
      const orders = all.map((s) => s.order);

      expect(orders).toEqual([...orders].sort((a, b) => a - b));
    });
  });

  describe('the default flag', () => {
    const flagged = async () =>
      (await app.caller.snippets.getAll()).filter((s) => s.isDefaultQuery).map((s) => s.id);

    it('is on the built-in default before materialization', async () => {
      expect(await flagged()).toEqual(['find-all']);
    });

    it('moves when another snippet takes it', async () => {
      await app.caller.snippets.update({ id: 'group-by', isDefaultQuery: true });

      expect(await flagged()).toEqual(['group-by']);
    });
  });

  describe('add', () => {
    it('materializes the defaults so the new snippet does not replace them', async () => {
      const created = await app.caller.snippets.add({
        name: 'Custom',
        description: 'mine',
        code: 'db.collection("x").find({})'
      });

      const all = await app.caller.snippets.getAll();
      expect(all.length).toBe(defaults.length + 1);
      expect(all.find((s) => s.id === created.id)?.name).toBe('Custom');
      // The built-ins survived materialization rather than being shadowed by the new row.
      expect(all.find((s) => s.id === 'find-all')).toBeDefined();
    });

    /**
     * `update` cleared the previous default before setting a new one; `add` skipped that step,
     * so a snippet added with the flag left TWO rows carrying it. The default then
     * read as whichever came first — the OLD one, so the newly-added "default" was silently
     * ignored — and `remove` refused to delete either, because each looked like the protected
     * default (fixed 2026-08-19).
     */
    it('moves the default flag rather than adding a second one', async () => {
      const before = (await app.caller.snippets.getAll()).find((s) => s.isDefaultQuery)!;

      const created = await app.caller.snippets.add({
        name: 'My default',
        description: 'mine',
        code: 'db.collection("x").find({})',
        isDefaultQuery: true
      });

      const all = await app.caller.snippets.getAll();
      expect(all.filter((s) => s.isDefaultQuery).map((s) => s.id)).toEqual([created.id]);
      // And the one that was the default is deletable again.
      await app.caller.snippets.remove(before.id);
      expect((await app.caller.snippets.getAll()).find((s) => s.id === before.id)).toBeUndefined();
    });

    it('materializes only once across successive writes', async () => {
      await app.caller.snippets.add({ name: 'One', description: '', code: 'a' });
      await app.caller.snippets.add({ name: 'Two', description: '', code: 'b' });

      const all = await app.caller.snippets.getAll();
      expect(all.length).toBe(defaults.length + 2);
    });

    it('appends after the materialized defaults', async () => {
      const created = await app.caller.snippets.add({ name: 'Last', description: '', code: 'c' });
      expect(created.order).toBe(defaults.length);
    });

    it('defaults an omitted description to an empty string', async () => {
      const created = await app.caller.snippets.add({ name: 'NoDesc', code: 'x' });
      expect(created.description).toBe('');
    });

    it('rejects an empty name', async () => {
      await rejection(app.caller.snippets.add({ name: '', description: '', code: 'x' }));
    });

    it('rejects empty code', async () => {
      await rejection(app.caller.snippets.add({ name: 'Empty', description: '', code: '' }));
    });
  });

  describe('update', () => {
    it('updates a built-in snippet addressed by its virtual id', async () => {
      // The id came from the synthesized list, before any row existed. Materialization has to
      // preserve it or this update silently matches nothing.
      await app.caller.snippets.update({ id: 'find-all', name: 'Renamed' });

      const all = await app.caller.snippets.getAll();
      expect(all.find((s) => s.id === 'find-all')?.name).toBe('Renamed');
    });

    it('leaves untouched fields alone', async () => {
      const before = (await app.caller.snippets.getAll()).find((s) => s.id === 'lookup')!;

      await app.caller.snippets.update({ id: 'lookup', name: 'Only Name' });

      const after = (await app.caller.snippets.getAll()).find((s) => s.id === 'lookup')!;
      expect(after.name).toBe('Only Name');
      expect(after.code).toBe(before.code);
      expect(after.description).toBe(before.description);
    });

    it('moves the default flag exclusively, leaving exactly one default', async () => {
      await app.caller.snippets.update({ id: 'sample', isDefaultQuery: true });

      const all = await app.caller.snippets.getAll();
      const flagged = all.filter((s) => s.isDefaultQuery);
      expect(flagged.map((s) => s.id)).toEqual(['sample']);
    });

    it('is a no-op for an unknown id rather than throwing', async () => {
      await app.caller.snippets.update({ id: 'does-not-exist', name: 'ghost' });

      const all = await app.caller.snippets.getAll();
      expect(all.some((s) => s.name === 'ghost')).toBe(false);
    });
  });

  describe('remove', () => {
    it('removes a non-default snippet', async () => {
      const created = await app.caller.snippets.add({ name: 'Temp', description: '', code: 'x' });

      await app.caller.snippets.remove(created.id);

      const all = await app.caller.snippets.getAll();
      expect(all.some((s) => s.id === created.id)).toBe(false);
    });

    it('refuses to remove the default query snippet', async () => {
      const error = await rejection(app.caller.snippets.remove('find-all'));
      expect(error.message).toMatch(/Cannot remove the default query snippet/);
    });

    it('still guards the default when the flag has been moved', async () => {
      await app.caller.snippets.update({ id: 'facet', isDefaultQuery: true });

      // 'find-all' is no longer the default, so it becomes removable...
      await app.caller.snippets.remove('find-all');
      // ...and the new default takes over the protection.
      await rejection(app.caller.snippets.remove('facet'));
    });
  });

  describe('reorder', () => {
    it('applies the given order', async () => {
      const ids = defaults.slice(0, 3).map((s) => s.id);
      const reversed = [...ids].reverse();

      await app.caller.snippets.reorder({ ids: reversed });

      const all = await app.caller.snippets.getAll();
      expect(all.slice(0, 3).map((s) => s.id)).toEqual(reversed);
    });

    it('materializes defaults before reordering them', async () => {
      await app.caller.snippets.reorder({ ids: [defaults[1]!.id, defaults[0]!.id] });

      const all = await app.caller.snippets.getAll();
      expect(all.length).toBe(defaults.length);
      expect(all[0]!.id).toBe(defaults[1]!.id);
    });
  });

  describe('resetToDefaults', () => {
    it('drops customizations and returns the built-in list', async () => {
      await app.caller.snippets.add({ name: 'Custom', description: '', code: 'x' });
      await app.caller.snippets.update({ id: 'find-all', name: 'Renamed' });

      await app.caller.snippets.resetToDefaults();

      const all = await app.caller.snippets.getAll();
      expect(all.map((s) => s.id)).toEqual(defaults.map((s) => s.id));
      expect(all.find((s) => s.id === 'find-all')?.name).toBe(defaults[0]!.name);
    });

    it('leaves the table empty so defaults are virtual again', async () => {
      await app.caller.snippets.add({ name: 'Custom', description: '', code: 'x' });
      await app.caller.snippets.resetToDefaults();

      const rows = app.sqlite.query('SELECT COUNT(*) as c FROM snippets').get() as { c: number };
      expect(rows.c).toBe(0);
    });
  });
});
