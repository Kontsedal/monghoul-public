import { defineController, signal } from '@kontsedal/olas-core';
import { createTestController } from '@kontsedal/olas-core/testing';
import { clusterMonitorController } from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import { databaseMapController } from '@renderer/features/databaseMap/databaseMap.controller';
import { queryTabController } from '@renderer/features/mongodbQuery/queryTab.controller';
import { redisTabController } from '@renderer/features/redis/redisTab.controller';
import { providerQueryController } from '@renderer/features/sqlQuery/providerQuery.controller';
import { userManagementController } from '@renderer/features/userManagement/userManagement.controller';
import {
  createSurfaceRegistry,
  SHIPPED_SURFACES,
  type SurfaceBehavior,
  type TabMemberApi
} from '@renderer/workspace/surfaces/providerRegistry';
import { type TabCollectionItem, tabMemberFactory } from '@renderer/workspace/tabMemberFactory';
import { tabRecordController } from '@renderer/workspace/tabs/tabRecordController';
import { TAB_TYPES } from '@shared/tabTypes';
import { describe, expect, it } from 'vitest';

/**
 * The behavior registry of the surfaces. A tab's controller and its always-awake flag come from the
 * registry; a registry built from a list takes a surface this build does not ship, through the same
 * factory the roots use.
 */
describe('the shipped surfaces', () => {
  it('give each tab type its own controller', () => {
    const controllerOf = Object.fromEntries(
      TAB_TYPES.map((type) => [type, tabMemberFactory({ id: 't', type }, true).controller])
    );
    expect(controllerOf).toEqual({
      query: queryTabController,
      markdown: tabRecordController,
      'json-viewer': tabRecordController,
      'cluster-monitor': clusterMonitorController,
      'user-management': userManagementController,
      'database-map': databaseMapController,
      // A PostgreSQL draft.
      'provider-query': providerQueryController,
      // A Redis tab.
      redis: redisTabController
    });
    expect([...SHIPPED_SURFACES.ids].sort()).toEqual([...TAB_TYPES].sort());
  });

  it('name the owner of each surface', () => {
    const owners = Object.fromEntries(
      SHIPPED_SURFACES.ids.map((id) => [id, SHIPPED_SURFACES.get(id)?.owner])
    );
    expect(owners).toEqual({
      query: 'mongodb',
      markdown: 'shell',
      'json-viewer': 'shell',
      'cluster-monitor': 'mongodb',
      'user-management': 'mongodb',
      'database-map': 'mongodb',
      'provider-query': 'postgresql',
      redis: 'redis'
    });
  });

  it('keep only the cluster monitor awake', () => {
    expect(SHIPPED_SURFACES.ids.filter((id) => SHIPPED_SURFACES.isAlwaysAwake(id))).toEqual([
      'cluster-monitor'
    ]);
  });

  it('give a type this build does not know the record controller, so its tab can close', () => {
    const item = { id: 't1', type: 'schema-designer' } as unknown as TabCollectionItem;
    expect(tabMemberFactory(item, true).controller).toBe(tabRecordController);
    expect(SHIPPED_SURFACES.get('toString')).toBeUndefined();
    expect(SHIPPED_SURFACES.isAlwaysAwake('schema-designer')).toBe(false);
  });

  it('pass identity and the once-shown seed as the props', () => {
    expect(tabMemberFactory({ id: 't9', type: 'query' }, false).props).toEqual({
      tabId: 't9',
      initialActive: false
    });
  });
});

describe('a registry built from a list', () => {
  it('refuses a surface registered twice', () => {
    const entry: SurfaceBehavior<TabMemberApi> = {
      surfaceId: 'markdown',
      owner: 'shell',
      controller: tabRecordController,
      alwaysAwake: false
    };
    expect(() => createSurfaceRegistry([entry, entry], tabRecordController)).toThrow(
      'Surface markdown is registered twice'
    );
  });

  /**
   * A surface with native entry points and no catalog, SQL editor, row columns or tree methods fits
   * the shared factory. It is a test registration only; no production code names it. The member's
   * api is the registry's own type, with no cast.
   */
  it('builds a test-only key browser through the same factory, with no catalog, SQL or grid', () => {
    const keyBrowser = defineController(
      (_ctx, props: { tabId: string; initialActive: boolean }) => ({
        tabId: props.tabId,
        entryPoints: ['Browse keys', 'Command console']
      })
    );
    const registry = createSurfaceRegistry(
      [
        { surfaceId: 'test.keyBrowser', owner: 'shell', controller: keyBrowser, alwaysAwake: false }
      ],
      keyBrowser
    );
    const host = defineController((ctx) => {
      const tabs = ctx.collection({
        source: signal([{ id: 'k1', type: 'test.keyBrowser' }]),
        keyOf: (item: { id: string; type: string }) => item.id,
        factory: (item: { id: string; type: string }) => tabMemberFactory(item, true, registry)
      });
      return { tabs };
    });

    const { api, dispose } = createTestController(host, { deps: {} as never });
    const member = api.tabs.get('k1');
    expect(member).toEqual({ tabId: 'k1', entryPoints: ['Browse keys', 'Command console'] });
    // @ts-expect-error The key browser's api has no query state: the registry keeps its own type.
    expect(member?.isLoading).toBeUndefined();
    for (const key of ['catalog', 'editor', 'result', 'grid', 'toolbar', 'execute']) {
      expect(member).not.toHaveProperty(key);
    }
    dispose();
  });
});
