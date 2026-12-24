import { afterAll, beforeEach, describe, expect, it } from 'bun:test';
import { SnippetsRepository } from '@sidecar/sidebar/snippetsRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/** The snippets table, against a real SQLite file. `snippets.unit.test.ts` covers the model. */

const { db, sqlite, path } = createTestDatabase('snippets-repository');
const repo = new SnippetsRepository(db);

const add = (id: string) => repo.add({ id, name: id, description: `about ${id}`, code: `${id}()` });
const ids = async () => (await repo.getAll()).map((snippet) => snippet.id);

beforeEach(() => repo.removeAll());

afterAll(() => {
  sqlite.close();
  cleanupTestDatabase(path);
});

describe('SnippetsRepository', () => {
  it('adds each snippet at the end, and answers the stored row', async () => {
    const first = await add('a');
    expect(first).toEqual({
      id: 'a',
      name: 'a',
      description: 'about a',
      code: 'a()',
      order: 0,
      isDefaultQuery: false
    });
    expect((await add('b')).order).toBe(1);
    expect(await repo.getById('b')).toMatchObject({ name: 'b', order: 1 });
    expect(await repo.count()).toBe(2);
  });

  it('makes an ID for a snippet that has none', async () => {
    const made = await repo.add({ name: 'n', description: '', code: 'c', isDefaultQuery: true });
    expect(await repo.getById(made.id)).toEqual(made);
    expect(made.isDefaultQuery).toBe(true);
  });

  it('addMany keeps the order each snippet carries', async () => {
    const row = { name: 'n', description: '', code: 'c', isDefaultQuery: false };
    await repo.addMany([
      { ...row, id: 'second', order: 1 },
      { ...row, id: 'first', order: 0 }
    ]);
    expect(await ids()).toEqual(['first', 'second']);
  });

  it('update changes only the fields it names, of that snippet', async () => {
    const a = await add('a');
    const b = await add('b');
    await repo.update('a', { name: 'renamed', isDefaultQuery: true });
    expect(await repo.getById('a')).toEqual({ ...a, name: 'renamed', isDefaultQuery: true });
    await repo.update('a', { description: '', code: 'new()' });
    expect(await repo.getById('a')).toMatchObject({
      name: 'renamed',
      description: '',
      code: 'new()'
    });
    expect(await repo.getById('b')).toEqual(b);
  });

  it('reorders by the given list, and removes only the snippet it names', async () => {
    for (const id of ['a', 'b', 'c']) await add(id);
    await repo.reorder(['c', 'a', 'b']);
    expect(await ids()).toEqual(['c', 'a', 'b']);
    await repo.remove('a');
    expect(await ids()).toEqual(['c', 'b']);
    expect(await repo.getById('a')).toBeNull();
  });
});
