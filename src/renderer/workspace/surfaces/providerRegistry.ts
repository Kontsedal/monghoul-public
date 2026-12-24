/**
 * The behavior registry of the workspace's surfaces (what a tab shows; the ID is the tab type).
 * Each registration names its provider, the controller factory the tab collection calls, and
 * whether the suspend driver keeps it awake. The views are in
 * `workspace/surfaces/surfacePresentation.tsx`, joined by ID with a parity test, so this module imports no
 * view. `createSurfaceRegistry` takes a list and a fallback, so tests can register extra surfaces;
 * it is generic over the api, so no cast is needed. An unknown ID gets the fallback (the record
 * controller), so a newer build's tab stays open and closable.
 */

import type { ControllerDef } from '@kontsedal/olas-core';
import {
  type ClusterMonitorApi,
  clusterMonitorController
} from '@renderer/features/clusterMonitor/clusterMonitor.controller';
import {
  type DatabaseMapApi,
  databaseMapController
} from '@renderer/features/databaseMap/databaseMap.controller';
import {
  type QueryTabApi,
  queryTabController
} from '@renderer/features/mongodbQuery/queryTab.controller';
import { type RedisTabApi, redisTabController } from '@renderer/features/redis/redisTab.controller';
import {
  type ProviderQueryApi,
  providerQueryController
} from '@renderer/features/sqlQuery/providerQuery.controller';
import {
  type UserManagementApi,
  userManagementController
} from '@renderer/features/userManagement/userManagement.controller';
import {
  type TabRecordApi,
  tabRecordController
} from '@renderer/workspace/tabs/tabRecordController';
import type { TabType } from '@shared/types';

/** The props every surface controller takes: identity, and the once-shown seed. */
export interface SurfaceMemberProps {
  tabId: string;
  initialActive: boolean;
}

/** Who owns a surface: a database provider, or the shell for a provider-neutral one. */
export type SurfaceOwner = 'mongodb' | 'postgresql' | 'redis' | 'shell';

/** A surface's controller: it takes the member props, and its api is one the registry allows. */
export type SurfaceController<Api> = ControllerDef<SurfaceMemberProps, Api>;

export interface SurfaceBehavior<Api> {
  /** The surface ID; for the shipped surfaces it is the tab type. */
  readonly surfaceId: string;
  readonly owner: SurfaceOwner;
  readonly controller: SurfaceController<Api>;
  /** The suspend driver never parks this surface: its background work is the point of it. */
  readonly alwaysAwake: boolean;
}

export interface SurfaceRegistry<Api> {
  /** The registration of `surfaceId`, or `undefined` for an ID this registry does not hold. */
  get(surfaceId: string): SurfaceBehavior<Api> | undefined;
  /** Every registered surface ID, in registration order. */
  readonly ids: readonly string[];
  /** The `{ controller, props }` a tab collection's factory returns for one tab. */
  member(
    surfaceId: string,
    props: SurfaceMemberProps
  ): { controller: SurfaceController<Api>; props: SurfaceMemberProps };
  /** Whether the suspend driver keeps this surface awake; `false` for an unknown ID. */
  isAlwaysAwake(surfaceId: string): boolean;
}

/**
 * A registry over `entries`, with `fallback` for an ID it does not hold. A duplicate ID throws,
 * because the second registration would hide the first one's controller without a trace.
 */
export function createSurfaceRegistry<Api>(
  entries: readonly SurfaceBehavior<Api>[],
  fallback: SurfaceController<Api>
): SurfaceRegistry<Api> {
  const byId = new Map<string, SurfaceBehavior<Api>>();
  for (const entry of entries) {
    if (byId.has(entry.surfaceId)) {
      throw new Error(`Surface ${entry.surfaceId} is registered twice`);
    }
    byId.set(entry.surfaceId, entry);
  }
  return {
    get: (surfaceId) => byId.get(surfaceId),
    ids: [...byId.keys()],
    member: (surfaceId, props) => ({
      controller: byId.get(surfaceId)?.controller ?? fallback,
      props
    }),
    isAlwaysAwake: (surfaceId) => byId.get(surfaceId)?.alwaysAwake ?? false
  };
}

/** The apis the shipped surfaces produce. */
export type TabMemberApi =
  | QueryTabApi
  | ClusterMonitorApi
  | UserManagementApi
  | DatabaseMapApi
  | ProviderQueryApi
  | RedisTabApi
  | TabRecordApi;

const surface = (
  surfaceId: TabType,
  owner: SurfaceOwner,
  controller: SurfaceController<TabMemberApi>,
  alwaysAwake = false
): SurfaceBehavior<TabMemberApi> => ({ surfaceId, owner, controller, alwaysAwake });

/**
 * The surfaces this build ships. `markdown` and `json-viewer` share the record controller and
 * belong to the shell. The cluster monitor stays awake: its poll keeps the history it charts.
 */
export const SHIPPED_SURFACES: SurfaceRegistry<TabMemberApi> = createSurfaceRegistry(
  [
    surface('query', 'mongodb', queryTabController),
    surface('markdown', 'shell', tabRecordController),
    surface('json-viewer', 'shell', tabRecordController),
    surface('cluster-monitor', 'mongodb', clusterMonitorController, true),
    surface('user-management', 'mongodb', userManagementController),
    surface('database-map', 'mongodb', databaseMapController),
    // A SQL draft.
    surface('provider-query', 'postgresql', providerQueryController),
    // A Redis tab: a key browser or a console.
    surface('redis', 'redis', redisTabController)
  ],
  tabRecordController
);
