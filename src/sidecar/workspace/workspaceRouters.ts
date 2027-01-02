/** The window, its panels and tabs, the UI state and the themes. */
import type { RouterDependencies } from '../routerDependencies';
import { createThemesRouter } from '../themes/themes';
import {
  createPanelRouter,
  createUIStateRouter,
  createWindowRouter,
  createWorkspaceRouter
} from './workspace';

/** The window, its panels and tabs, the UI state and the themes. */
export function workspaceRouters(
  deps: Pick<RouterDependencies, 'workspaceModel' | 'uiStateModel' | 'themesModel'>
) {
  const { workspaceModel, uiStateModel } = deps;
  return {
    workspace: createWorkspaceRouter({ workspaceModel, uiStateModel }),
    uiState: createUIStateRouter({ uiStateModel }),
    panel: createPanelRouter({ workspaceModel }),
    window: createWindowRouter({ workspaceModel }),
    themes: createThemesRouter({ themesModel: deps.themesModel })
  };
}
