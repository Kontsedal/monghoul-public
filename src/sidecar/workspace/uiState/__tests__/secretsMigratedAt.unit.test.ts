import { afterEach, describe, expect, it } from 'bun:test';
import { stampSecretKeyIn, UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

/**
 * `ui_state.secrets_migrated_at` is a seconds column (Drizzle `mode: 'timestamp'`). The sweep must
 * stamp seconds: milliseconds would make the status read a date about 1000 times too far ahead.
 */
describe('the secrets sweep time', () => {
  let path: string | undefined;
  afterEach(() => {
    if (path) cleanupTestDatabase(path);
    path = undefined;
  });

  /** A store with its `ui_state` row, which the repository's first read inserts. */
  async function store(name: string) {
    const opened = createTestDatabase(name);
    path = opened.path;
    const repo = new UIStateRepository(opened.db);
    await repo.getSecretKeyId();
    return { ...opened, repo };
  }

  const at = new Date('2026-11-04T08:30:15.000Z');

  it('the stamp writes seconds, and the status reads the same time back', async () => {
    const { sqlite, repo } = await store('migrated-at-stamp');
    stampSecretKeyIn(sqlite, 'fp-1', at);

    const raw = sqlite
      .query('SELECT secrets_migrated_at AS v FROM ui_state WHERE id = 1')
      .get() as {
      v: number;
    };
    expect(raw.v).toBe(at.getTime() / 1000);
    expect((await repo.getSecretsMigratedAt())?.toISOString()).toBe(at.toISOString());
    expect(await repo.getSecretKeyId()).toBe('fp-1');
  });

  it('a millisecond value an older sweep wrote reads as its own time', async () => {
    const { sqlite, repo } = await store('migrated-at-ms');
    sqlite.query('UPDATE ui_state SET secrets_migrated_at = ? WHERE id = 1').run(at.getTime());
    expect((await repo.getSecretsMigratedAt())?.toISOString()).toBe(at.toISOString());
  });

  it('no sweep reads as null', async () => {
    const { repo } = await store('migrated-at-none');
    expect(await repo.getSecretsMigratedAt()).toBeNull();
  });
});
