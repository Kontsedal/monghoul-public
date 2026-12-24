import { afterEach, describe, expect, it } from 'bun:test';
import { UIStateRepository } from '@sidecar/workspace/uiState/uiStateRepository';
import { cleanupTestDatabase, createTestDatabase } from '@tests/helpers/database';

describe('UIStateRepository.featureVisibility', () => {
  let path: string | undefined;

  afterEach(() => {
    if (path) cleanupTestDatabase(path);
    path = undefined;
  });

  function makeRepo(name: string) {
    const { db, path: p } = createTestDatabase(name);
    path = p;
    return new UIStateRepository(db);
  }

  it('defaults to an empty map when nothing stored', async () => {
    const repo = makeRepo('fv-default');
    expect(await repo.getFeatureVisibility()).toEqual({});
  });

  it('persists and returns a visibility map (round-trip survives a fresh read)', async () => {
    const repo = makeRepo('fv-roundtrip');
    await repo.setFeatureVisibility({ 'footer.mcp': false, 'sidebar.pinned': false });
    expect(await repo.getFeatureVisibility()).toEqual({
      'footer.mcp': false,
      'sidebar.pinned': false
    });
  });

  it('replaces the whole map on set (only the latest overrides remain)', async () => {
    const repo = makeRepo('fv-overwrite');
    await repo.setFeatureVisibility({ 'footer.mcp': false });
    await repo.setFeatureVisibility({ 'sidebar.favorites': false });
    expect(await repo.getFeatureVisibility()).toEqual({ 'sidebar.favorites': false });
  });
});
