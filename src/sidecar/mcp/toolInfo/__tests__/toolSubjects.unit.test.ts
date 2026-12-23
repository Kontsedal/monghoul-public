/**
 * Naming the thing an approval is about, when the only argument is an opaque id.
 *
 * Seven gateable tools take nothing but an id, and `presentTool` is a pure synchronous function
 * over the redacted arguments, so the best it could say alone is *Remove an item from the
 * sidebar*, over a UUID that names nothing to a human.
 *
 * What is pinned here is the lookup and, above all, the FAILURE modes: every one of them has to
 * answer `undefined` rather than throw, because an approval that never appears is a request the
 * user cannot answer at all, which is far worse than a card that says "an item".
 */
import { describe, expect, it } from 'bun:test';
import { createSubjectResolver } from '@sidecar/mcp/toolInfo/toolSubjects';

function resolverWith(over: Record<string, unknown> = {}) {
  return createSubjectResolver({
    sidebarTreeModel: {
      getById: async (id: string) =>
        id === 'node-1' ? { id, name: 'Reports', nodeType: 'folder' } : null
    },
    workspaceModel: {
      getTab: async (id: string) => (id === 'tab-1' ? { id, title: 'Daily orders' } : undefined)
    },
    themesModel: {
      getById: async (id: string) => (id === 'theme-1' ? { id, name: 'Midnight' } : null)
    },
    favoriteQueriesModel: {
      getAll: async () => [{ id: 'fav-1', name: 'Top customers' }]
    },
    operationsModel: {
      getAll: () => [{ id: 'op-1', title: 'Copy orders → orders_backup' }]
    },
    ...over
  } as never);
}

describe('the seven id-only tools', () => {
  it.each([
    ['sidebar_node_remove', { id: 'node-1' }, 'Reports'],
    ['tab_close', { tabId: 'tab-1' }, 'Daily orders'],
    ['tab_clone', { tabId: 'tab-1' }, 'Daily orders'],
    ['theme_delete', { themeId: 'theme-1' }, 'Midnight'],
    ['favorite_remove', { id: 'fav-1' }, 'Top customers'],
    ['operation_cancel', { operationId: 'op-1' }, 'Copy orders → orders_backup']
  ])('names the subject of %s', async (tool, args, expected) => {
    expect(await resolverWith().resolve(tool as string, args)).toBe(expected as string);
  });

  /** The v1 `taskId` is gone: an operation is named by `operationId` only. */
  it('reads no subject from the retired taskId argument', async () => {
    expect(await resolverWith().resolve('operation_cancel', { taskId: 'op-1' })).toBeUndefined();
  });
});

describe('the failure modes, every one of which must be soft', () => {
  it('answers undefined for an id that names nothing', async () => {
    // A node deleted between the request and the card. The presenter falls back to "an item",
    // which is worse copy and a working approval.
    expect(await resolverWith().resolve('sidebar_node_remove', { id: 'gone' })).toBeUndefined();
  });

  it('answers undefined for a subject with no name of its own', async () => {
    // An ITEM node is a pointer at a connection or a saved query and carries `name: null`. A
    // guess would be worse than the indefinite article.
    const resolver = resolverWith({
      sidebarTreeModel: { getById: async () => ({ id: 'n', name: null, nodeType: 'connection' }) }
    });

    expect(await resolver.resolve('sidebar_node_remove', { id: 'n' })).toBeUndefined();
  });

  it('treats a blank name as no name', async () => {
    const resolver = resolverWith({
      workspaceModel: { getTab: async () => ({ id: 't', title: '   ' }) }
    });

    expect(await resolver.resolve('tab_close', { tabId: 't' })).toBeUndefined();
  });

  /**
   * THE case. A read that throws must not take the approval with it — the gate awaits this
   * before it can raise a card, so a rejection here would mean the user is never asked and the
   * assistant waits out its full ten-minute TTL for a decision nobody was offered.
   */
  it('swallows a failing read rather than failing the approval', async () => {
    const resolver = resolverWith({
      themesModel: {
        getById: async () => {
          throw new Error('database is locked');
        }
      }
    });

    expect(await resolver.resolve('theme_delete', { themeId: 'theme-1' })).toBeUndefined();
  });

  it('answers undefined when the call carries no id at all', async () => {
    expect(await resolverWith().resolve('tab_close', {})).toBeUndefined();
    expect(await resolverWith().resolve('tab_close', undefined)).toBeUndefined();
    expect(await resolverWith().resolve('tab_close', 'not an object')).toBeUndefined();
  });
});

describe('every other tool', () => {
  /**
   * The table is deliberately short. Forty-odd tools already name their subject in words —
   * `sidebar_folder_create` carries the folder name, `query_execute` the connection and database
   * — and a lookup for those would be a read that changes nothing.
   */
  it.each(['query_execute', 'sidebar_folder_create', 'mongodb_database_copy', 'profile_list'])(
    'stands down for %s',
    async (tool) => {
      expect(await resolverWith().resolve(tool, { id: 'node-1', tabId: 'tab-1' })).toBeUndefined();
    }
  );
});
