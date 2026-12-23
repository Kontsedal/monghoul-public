/**
 * The presentation registry of the workspace's surfaces.
 *
 * One lazy view per surface ID, the presentation half of `workspace/surfaces/providerRegistry.ts`.
 * The two are joined by the surface ID only: this file imports no controller, and the behavior
 * registry imports no view. `surfacePresentation.client.test.ts` holds the two ID sets equal, so a
 * surface with a controller and no view, or the reverse, fails a test rather than a render.
 *
 * The views are lazy so that a tab type's code (Monaco above all) loads with its first tab, not
 * with the app. The icon of each surface is `TAB_ICON` (`components/tabs/tabIcons.ts`); it sits in
 * `components/` because the shared tab strip and its drag preview draw it too.
 *
 * A surface can also register a toolbar, which the tab panel mounts above
 * the view of the active tab. The toolbar attaches to the tab's member by its ID, so its state
 * survives a tab switch. It is not lazy: the tab panel draws it with the strip.
 */

import { QueryToolbar } from '@renderer/features/mongodbQuery/queryToolbar';
import { RedisConsoleToolbar } from '@renderer/features/redis/console/redisConsoleToolbar';
import { ProviderQueryToolbar } from '@renderer/features/sqlQuery/toolbar/providerToolbar';
import type { TabType } from '@shared/types';
import { type ComponentType, type LazyExoticComponent, lazy } from 'react';

/** What every surface view takes: identity, and whether its tab is the visible one. */
export interface SurfaceViewProps {
  tabId: string;
  isActive?: boolean;
}

export const SURFACE_VIEWS: Record<
  TabType,
  LazyExoticComponent<ComponentType<SurfaceViewProps>>
> = {
  query: lazy(() => import('@renderer/features/mongodbQuery')),
  markdown: lazy(() => import('@renderer/features/markdownViewer')),
  'json-viewer': lazy(() => import('@renderer/features/jsonViewer')),
  'cluster-monitor': lazy(() => import('@renderer/features/clusterMonitor')),
  'user-management': lazy(() => import('@renderer/features/userManagement')),
  'database-map': lazy(() => import('@renderer/features/databaseMap')),
  // A PostgreSQL draft; its toolbar is MongoDB's, below.
  'provider-query': lazy(() => import('@renderer/features/sqlQuery')),
  // Redis's key browser and console, one tab type.
  redis: lazy(() => import('@renderer/features/redis'))
};

/**
 * The view of `surfaceId`, or `undefined` for an ID this build does not know. `Object.hasOwn`,
 * because `in` would answer TRUE for `toString` and hand React a prototype member.
 */
export function surfaceViewFor(
  surfaceId: string
): LazyExoticComponent<ComponentType<SurfaceViewProps>> | undefined {
  return Object.hasOwn(SURFACE_VIEWS, surfaceId)
    ? SURFACE_VIEWS[surfaceId as keyof typeof SURFACE_VIEWS]
    : undefined;
}

export interface SurfaceToolbarProps {
  tabId: string;
  /** The detached window passes `app-no-drag`, as its title bar is a drag region. */
  className?: string;
}

/** The toolbars of the surfaces that have one. */
export const SURFACE_TOOLBARS: Partial<Record<TabType, ComponentType<SurfaceToolbarProps>>> = {
  query: QueryToolbar,
  'provider-query': ProviderQueryToolbar,
  // A Redis console's toolbar; a key browser's is its own filter bar.
  redis: RedisConsoleToolbar
};

/** The toolbar of `surfaceId`, or `undefined` when it has none. `Object.hasOwn`, as above. */
export function surfaceToolbarFor(
  surfaceId: string
): ComponentType<SurfaceToolbarProps> | undefined {
  return Object.hasOwn(SURFACE_TOOLBARS, surfaceId)
    ? SURFACE_TOOLBARS[surfaceId as TabType]
    : undefined;
}
