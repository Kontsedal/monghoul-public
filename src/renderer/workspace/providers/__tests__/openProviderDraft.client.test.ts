import { consumeFreshTab } from '@renderer/utils/freshTabs';
import { openProviderDraft, openSqlDraft } from '@renderer/workspace/providers/openProviderDraft';
import type { PostgresqlRelationLocator } from '@shared/providers/providerTab';
import { describe, expect, it, vi } from 'vitest';

/**
 * Browse: each open creates a new draft, as a MongoDB collection opens a new tab each time, and the
 * editor takes the focus. A failure says why and opens nothing.
 */

const relation = (name: string): PostgresqlRelationLocator => ({
  version: 1,
  providerId: 'postgresql',
  kind: 'table',
  database: 'shop',
  schema: 'sales',
  name
});

function setup(
  tabs: Record<string, unknown>,
  create?: () => Promise<{ id: string }>,
  windows: unknown[] = []
) {
  const activated: string[] = [];
  const created: unknown[] = [];
  const focused: string[] = [];
  const focusedWindows: string[] = [];
  const toast = { error: vi.fn() };
  const deps = {
    toast,
    editorBuffer: { requestFocus: (id: string) => focused.push(id) },
    platform: { focusWindow: async (id: string) => void focusedWindows.push(id) },
    trpc: {
      workspace: { get: { query: async () => ({ tabs, windows }) } },
      tab: {
        activate: {
          mutate: async (vars: { id: string }) => {
            activated.push(vars.id);
          }
        }
      },
      providerTabs: {
        create: {
          mutate: async (vars: unknown) => {
            created.push(vars);
            return create ? create() : { id: 'new' };
          }
        }
      }
    }
  };
  return { deps: deps as never, activated, created, focused, focusedWindows, toast };
}

const draft = (id: string, patch: Record<string, unknown>) => ({
  id,
  type: 'provider-query',
  connectionId: 'pg1',
  originResource: relation('orders'),
  ...patch
});

describe('openProviderDraft', () => {
  it('opens a new draft each time, also when one of the same relation is open', async () => {
    const { deps, activated, created, focused } = setup({
      d1: draft('d1', {}),
      d2: draft('d2', { connectionId: 'pg2' })
    });
    expect(await openProviderDraft(deps, 'pg1', relation('orders'))).toBe('new');
    expect(activated).toEqual([]);
    expect(created).toEqual([{ connectionId: 'pg1', browse: relation('orders'), format: true }]);
    expect(focused).toEqual(['new']);
    // The new Browse draft is fresh, so it runs once when it shows.
    expect(consumeFreshTab('new')).toBe(true);
  });

  it('a Browse a detached window opens asks the main window to run it, and marks nothing here', async () => {
    const { deps, created } = setup({}, async () => ({ id: 'main-shown' }));
    expect(await openProviderDraft(deps, 'pg1', relation('orders'), { inMainWindow: true })).toBe(
      'main-shown'
    );
    expect(created).toEqual([
      { connectionId: 'pg1', browse: relation('orders'), format: true, autorun: true }
    ]);
    expect(consumeFreshTab('main-shown')).toBe(false);
  });

  it("Mod+Enter's draft is the same draft with no fresh mark, so it runs nothing", async () => {
    const { deps, created, focused } = setup({}, async () => ({ id: 'plain' }));
    expect(await openSqlDraft(deps, 'pg1', relation('orders'))).toBe('plain');
    expect(created).toEqual([{ connectionId: 'pg1', browse: relation('orders'), format: true }]);
    expect(focused).toEqual(['plain']);
    expect(consumeFreshTab('plain')).toBe(false);
  });

  it('a refused SELECT draft says why, as Browse does', async () => {
    const { deps, toast } = setup({}, async () => {
      throw new Error('This relation has no column.');
    });
    expect(await openSqlDraft(deps, 'pg1', relation('orders'))).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Could not open the query', {
      detail: 'This relation has no column.'
    });
  });

  it('a refused Browse says why and focuses nothing', async () => {
    const { deps, focused, toast } = setup({}, async () => {
      throw new Error('This relation has no column.');
    });
    expect(await openProviderDraft(deps, 'pg1', relation('orders'))).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('Could not open the query', {
      detail: 'This relation has no column.'
    });
    expect(focused).toEqual([]);
  });
});
