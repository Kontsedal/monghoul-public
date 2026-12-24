import { createTestController } from '@kontsedal/olas-core/testing';
import { exportMapImageModalController } from '@renderer/features/modals/database/exportMapImageModal/exportMapImageModal.controller';
import type { DatabaseMap, DatabaseMapRelationship } from '@shared/databaseMap/databaseMap';
import { getBuiltInThemes } from '@shared/theme/defaults';
import { describe, expect, it, vi } from 'vitest';

const REL: DatabaseMapRelationship = {
  id: 'r1',
  source: { collection: 'orders', path: 'customerId' },
  target: { collection: 'customers', path: '_id' },
  tier: 'verified',
  score: 90,
  evidence: null,
  verdict: null,
  origin: 'scan',
  updatedAt: 'x'
};

const MAP: DatabaseMap = {
  connectionId: 'c',
  dbName: 'shop',
  collections: [
    {
      name: 'orders',
      kind: 'collection',
      status: 'done',
      fields: [
        { path: '_id', depth: 0, type: 'ObjectId', optional: false },
        { path: 'customerId', depth: 0, type: 'ObjectId', optional: false }
      ]
    },
    {
      name: 'customers',
      kind: 'collection',
      status: 'done',
      fields: [{ path: '_id', depth: 0, type: 'ObjectId', optional: false }]
    }
  ],
  relationships: [REL],
  findings: [],
  scan: null
};

function setup(saveTo: string | null = 'C:/out/shop-map.png') {
  const writeFile = vi.fn(async (_input: { grant: string; content: string }) => ({}));
  const writeBinaryFile = vi.fn(async () => ({}));
  const deps = {
    trpc: {
      themes: { getAll: { query: async () => [] } },
      system: { writeFile: { mutate: writeFile }, writeBinaryFile: { mutate: writeBinaryFile } }
    },
    // The host dialog answers the path with its grant.
    dialog: {
      saveFileGrant: vi.fn(async () => (saveTo ? { path: saveTo, grant: 'g-write' } : null))
    },
    modals: { close: vi.fn() },
    toast: { success: vi.fn(), error: vi.fn() },
    theme: { current: () => getBuiltInThemes()[0] },
    now: () => Date.parse('2026-09-29T10:00:00Z')
  };
  const c = createTestController(exportMapImageModalController, {
    deps: deps as never,
    props: {
      connectionName: 'prod',
      dbName: 'shop',
      map: MAP,
      shown: [REL],
      screen: { fieldsMode: 'all', expanded: [] },
      modalId: 'm1'
    }
  });
  return { c, deps, writeFile, writeBinaryFile };
}

const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

describe('Export image', () => {
  it('starts on a light theme, titles the image, and draws it', async () => {
    const { c } = setup();
    await settle();
    expect(c.api.themeId.value).toBe('monghoul-light');
    expect(c.api.titleText).toBe('shop on prod · 29 Sep 2026');
    expect(c.api.image.value?.svg).toContain('>customers</text>');
    expect(c.api.sizeText.value).toMatch(/px at 2×$/);
    c.dispose();
  });

  it('saves an SVG as text, and a PNG through the rasterizer at the chosen scale', async () => {
    const { c, deps, writeFile, writeBinaryFile } = setup();
    await settle();
    c.api.format.set('svg');
    await c.api.save(vi.fn());
    expect(deps.dialog.saveFileGrant).toHaveBeenLastCalledWith('svg', 'shop-map-2026-09-29');
    expect(writeFile.mock.lastCall?.[0]).toMatchObject({ grant: 'g-write' });

    c.api.format.set('png');
    c.api.scale.set(3);
    const rasterize = vi.fn(
      async (_svg: string, _w: number, _h: number, _scale: number) => 'BASE64'
    );
    await c.api.save(rasterize);
    expect(rasterize.mock.lastCall?.[3]).toBe(3);
    expect(writeBinaryFile).toHaveBeenLastCalledWith({ grant: 'g-write', base64: 'BASE64' });
    expect(deps.modals.close).toHaveBeenCalledWith('m1');
    c.dispose();
  });

  it('writes nothing and says nothing when the save dialog is cancelled', async () => {
    const { c, deps, writeFile, writeBinaryFile } = setup(null);
    await settle();
    await c.api.save(vi.fn());
    expect(writeFile).not.toHaveBeenCalled();
    expect(writeBinaryFile).not.toHaveBeenCalled();
    expect(deps.toast.success).not.toHaveBeenCalled();
    expect(deps.toast.error).not.toHaveBeenCalled();
    c.dispose();
  });

  it('reports a host dialog that fails', async () => {
    const { c, deps, writeFile } = setup();
    deps.dialog.saveFileGrant.mockRejectedValueOnce(new Error('The sidecar is not ready'));
    await settle();
    await c.api.save(vi.fn());
    expect(writeFile).not.toHaveBeenCalled();
    expect(deps.toast.error).toHaveBeenCalledWith('The image was not saved', {
      detail: 'The sidecar is not ready'
    });
    expect(c.api.saving.peek()).toBe(false);
    c.dispose();
  });
});
