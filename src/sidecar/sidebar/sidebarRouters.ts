/** The sidebar's tree, favorites and snippets. */
import type { RouterDependencies, SharedDeps } from '../routerDependencies';
import { createFavoriteQueriesRouter } from './favoriteQueries';
import { createSidebarTreeRouter } from './sidebarTree';
import { createSnippetsRouter } from './snippets';

/** The sidebar's tree, favorites and snippets. */
export function sidebarRouters(
  deps: Pick<
    RouterDependencies,
    | 'runtime'
    | 'workspaceModel'
    | 'favoriteQueriesModel'
    | 'pinnedCollectionsModel'
    | 'sidebarTreeModel'
    | 'snippetsModel'
  >,
  { providerOf }: SharedDeps
) {
  const { favoriteQueriesModel } = deps;
  return {
    favoriteQueries: createFavoriteQueriesRouter({
      favoriteQueriesModel,
      workspaceModel: deps.workspaceModel,
      providerOf
    }),
    sidebarTree: createSidebarTreeRouter({
      sidebarTreeModel: deps.sidebarTreeModel,
      connectionService: deps.runtime.connectionService,
      favoriteQueriesModel,
      pinnedCollectionsModel: deps.pinnedCollectionsModel,
      postgresqlPins: deps.runtime.postgresqlPins
    }),
    snippets: createSnippetsRouter({ snippetsModel: deps.snippetsModel })
  };
}
