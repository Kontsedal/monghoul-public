import { beforeEach, describe, expect, it, mock } from 'bun:test';
import { getDefaultSnippets } from '@shared/snippetDefaults';
import { SnippetsModel } from '@sidecar/sidebar/snippetsModel';
import type { Snippet, SnippetsRepository } from '@sidecar/sidebar/snippetsRepository';
import { rejection } from '@tests/helpers/rejection';

function createMockRepository(): SnippetsRepository & { _store: Snippet[] } {
  const store: Snippet[] = [];

  const repo = {
    _store: store,

    getAll: mock(async () => [...store].sort((a, b) => a.order - b.order)),

    getById: mock(async (id: string) => store.find((s) => s.id === id) ?? null),

    add: mock(
      async (data: {
        id?: string;
        name: string;
        description: string;
        code: string;
        isDefaultQuery?: boolean;
      }) => {
        const maxOrder = store.length > 0 ? Math.max(...store.map((s) => s.order)) : -1;
        const snippet: Snippet = {
          id: data.id || crypto.randomUUID(),
          name: data.name,
          description: data.description,
          code: data.code,
          order: maxOrder + 1,
          isDefaultQuery: data.isDefaultQuery ?? false
        };
        store.push(snippet);
        return snippet;
      }
    ),

    addMany: mock(async (items: Snippet[]) => {
      store.push(...items);
    }),

    update: mock(async (id: string, updates: Partial<Snippet>) => {
      const idx = store.findIndex((s) => s.id === id);
      if (idx >= 0) {
        Object.assign(store[idx]!, updates);
      }
    }),

    remove: mock(async (id: string) => {
      const idx = store.findIndex((s) => s.id === id);
      if (idx >= 0) store.splice(idx, 1);
    }),

    removeAll: mock(async () => {
      store.length = 0;
    }),

    reorder: mock(async (ids: string[]) => {
      for (let i = 0; i < ids.length; i++) {
        const s = store.find((s) => s.id === ids[i]);
        if (s) s.order = i;
      }
    }),

    count: mock(async () => store.length)
  };

  return repo as unknown as SnippetsRepository & { _store: Snippet[] };
}

describe('SnippetsModel', () => {
  let repo: ReturnType<typeof createMockRepository>;
  let model: SnippetsModel;

  beforeEach(() => {
    repo = createMockRepository();
    model = new SnippetsModel(repo);
  });

  describe('getAll', () => {
    it('returns default snippets when DB is empty', async () => {
      const result = await model.getAll();
      const defaults = getDefaultSnippets();

      expect(result.length).toBe(defaults.length);
      expect(result[0]!.id).toBe('find-all');
      expect(result[0]!.isDefaultQuery).toBe(true);
    });

    it('returns DB snippets when DB is populated', async () => {
      repo._store.push({
        id: 'custom-1',
        name: 'Custom',
        description: 'A custom snippet',
        code: 'db.collection("test").find({})',
        order: 0,
        isDefaultQuery: true
      });

      const result = await model.getAll();
      expect(result.length).toBe(1);
      expect(result[0]!.id).toBe('custom-1');
    });

    it('does not call repo.getAll when DB is empty', async () => {
      await model.getAll();
      expect(repo.getAll).not.toHaveBeenCalled();
    });
  });

  describe('add', () => {
    it('materializes defaults before adding', async () => {
      await model.add({ name: 'New', description: 'Desc', code: 'code' });

      const defaults = getDefaultSnippets();
      expect(repo.addMany).toHaveBeenCalledTimes(1);
      expect(repo.add).toHaveBeenCalledTimes(1);
      expect(repo._store.length).toBe(defaults.length + 1);
    });

    it('does not re-materialize when DB already has data', async () => {
      repo._store.push({
        id: 'existing',
        name: 'Existing',
        description: '',
        code: 'code',
        order: 0,
        isDefaultQuery: true
      });

      await model.add({ name: 'New', description: 'Desc', code: 'code' });
      expect(repo.addMany).not.toHaveBeenCalled();
      expect(repo._store.length).toBe(2);
    });
  });

  describe('update', () => {
    it('materializes defaults before updating', async () => {
      await model.update('find-all', { name: 'Find Everything' });

      const defaults = getDefaultSnippets();
      expect(repo.addMany).toHaveBeenCalledTimes(1);
      expect(repo.update).toHaveBeenCalledTimes(1);
      expect(repo._store.length).toBe(defaults.length);
    });

    it('unsets previous default when setting a new one', async () => {
      repo._store.push(
        { id: 'a', name: 'A', description: '', code: 'code', order: 0, isDefaultQuery: true },
        { id: 'b', name: 'B', description: '', code: 'code', order: 1, isDefaultQuery: false }
      );

      await model.update('b', { isDefaultQuery: true });

      expect(repo.update).toHaveBeenCalledTimes(2);
      expect(repo._store.find((s) => s.id === 'a')!.isDefaultQuery).toBe(false);
      expect(repo._store.find((s) => s.id === 'b')!.isDefaultQuery).toBe(true);
    });
  });

  describe('remove', () => {
    it('materializes defaults before removing', async () => {
      await model.remove('insert-one');

      const defaults = getDefaultSnippets();
      expect(repo.addMany).toHaveBeenCalledTimes(1);
      expect(repo.remove).toHaveBeenCalledTimes(1);
      expect(repo._store.length).toBe(defaults.length - 1);
    });

    it('throws when removing the default query snippet', async () => {
      repo._store.push(
        { id: 'a', name: 'A', description: '', code: 'code', order: 0, isDefaultQuery: true },
        { id: 'b', name: 'B', description: '', code: 'code', order: 1, isDefaultQuery: false }
      );

      const error = await rejection(model.remove('a'));
      expect(error.message).toContain('Cannot remove the default query snippet');
      expect(repo._store.length).toBe(2);
    });

    it('allows removing non-default snippets', async () => {
      repo._store.push(
        { id: 'a', name: 'A', description: '', code: 'code', order: 0, isDefaultQuery: true },
        { id: 'b', name: 'B', description: '', code: 'code', order: 1, isDefaultQuery: false }
      );

      await model.remove('b');
      expect(repo._store.length).toBe(1);
      expect(repo._store[0]!.id).toBe('a');
    });
  });

  describe('reorder', () => {
    it('delegates to repository', async () => {
      repo._store.push(
        { id: 'a', name: 'A', description: '', code: 'code', order: 0, isDefaultQuery: false },
        { id: 'b', name: 'B', description: '', code: 'code', order: 1, isDefaultQuery: false }
      );

      await model.reorder(['b', 'a']);
      expect(repo.reorder).toHaveBeenCalledWith(['b', 'a']);
    });
  });

  describe('resetToDefaults', () => {
    it('clears all DB rows', async () => {
      repo._store.push({
        id: 'a',
        name: 'A',
        description: '',
        code: 'code',
        order: 0,
        isDefaultQuery: false
      });

      await model.resetToDefaults();
      expect(repo.removeAll).toHaveBeenCalledTimes(1);
      expect(repo._store.length).toBe(0);
    });

    it('after reset, getAll returns defaults again', async () => {
      repo._store.push({
        id: 'custom',
        name: 'Custom',
        description: '',
        code: 'code',
        order: 0,
        isDefaultQuery: true
      });

      await model.resetToDefaults();
      const result = await model.getAll();
      const defaults = getDefaultSnippets();
      expect(result.length).toBe(defaults.length);
      expect(result[0]!.id).toBe('find-all');
    });
  });
});
